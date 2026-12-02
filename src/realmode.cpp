#include "realmode.hpp"

#include <sched.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <fstream>
#include <mutex>

namespace realmode {
namespace {

std::mutex gRunMutex;  // one real experiment at a time

int64_t nowNs() {
  timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return static_cast<int64_t>(ts.tv_sec) * 1000000000LL + ts.tv_nsec;
}

void sleepUntil(int64_t ns) {
  timespec ts;
  ts.tv_sec = ns / 1000000000LL;
  ts.tv_nsec = ns % 1000000000LL;
  while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, nullptr) == EINTR) {
  }
}

double toMs(int64_t ns) { return ns / 1e6; }
double tvMs(const timeval& tv) { return tv.tv_sec * 1000.0 + tv.tv_usec / 1000.0; }

// The CPU all workers are pinned to: the highest-numbered CPU we may use.
int pickCpu() {
  cpu_set_t set;
  CPU_ZERO(&set);
  if (sched_getaffinity(0, sizeof set, &set) != 0) return -1;
  for (int c = CPU_SETSIZE - 1; c >= 0; --c) {
    if (CPU_ISSET(c, &set)) return c;
  }
  return -1;
}

// Forks a CPU-bound worker that stops itself immediately and, once resumed,
// burns exactly `budgetNs` of its own CPU time before exiting.
// Only async-signal-safe calls are made in the child.
pid_t spawnWorker(int cpu, int64_t budgetNs) {
  pid_t pid = fork();
  if (pid < 0) return -1;
  if (pid == 0) {
    if (cpu >= 0) {
      cpu_set_t set;
      CPU_ZERO(&set);
      CPU_SET(cpu, &set);
      sched_setaffinity(0, sizeof set, &set);
    }
    raise(SIGSTOP);
    volatile uint64_t x = 0x9E3779B97F4A7C15ULL;
    timespec ts;
    for (;;) {
      for (int k = 0; k < 4096; ++k) x = x * 6364136223846793005ULL + 1442695040888963407ULL;
      clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts);
      if (static_cast<int64_t>(ts.tv_sec) * 1000000000LL + ts.tv_nsec >= budgetNs) break;
    }
    _exit(0);
  }
  int status = 0;
  pid_t r;
  do { r = waitpid(pid, &status, WUNTRACED); } while (r < 0 && errno == EINTR);
  if (r != pid || !WIFSTOPPED(status)) {
    kill(pid, SIGKILL);
    waitpid(pid, &status, 0);
    return -1;
  }
  return pid;
}

void killAll(const std::vector<pid_t>& pids, const std::vector<bool>& exited) {
  for (size_t i = 0; i < pids.size(); ++i) {
    if (pids[i] > 0 && !exited[i]) {
      kill(pids[i], SIGKILL);
      kill(pids[i], SIGCONT);
      int st;
      waitpid(pids[i], &st, 0);
    }
  }
}

void fillUsage(ProcOut& p, const rusage& ru) {
  p.userMs = tvMs(ru.ru_utime);
  p.sysMs = tvMs(ru.ru_stime);
  p.voluntarySwitches = ru.ru_nvcsw;
  p.involuntarySwitches = ru.ru_nivcsw;
  p.maxRssKb = ru.ru_maxrss;
  p.minorFaults = ru.ru_minflt;
}

struct Session {
  Output out;
  std::vector<pid_t> pids;
  std::vector<bool> exited;
  rusage before{};
  int64_t t0 = 0;

  bool start(const std::vector<sched::Process>& procs, int unitMs, const char* mode) {
    out.mode = mode;
    out.unitMs = unitMs;
    out.cpu = pickCpu();
    getrusage(RUSAGE_CHILDREN, &before);
    const int n = static_cast<int>(procs.size());
    pids.assign(n, -1);
    exited.assign(n, false);
    out.procs.resize(n);
    for (int i = 0; i < n; ++i) {
      int64_t budget = static_cast<int64_t>(procs[i].burst) * unitMs * 1000000LL;
      pids[i] = spawnWorker(out.cpu, budget);
      if (pids[i] < 0) {
        out.error = "fork() failed while creating the worker for " + procs[i].id;
        killAll(pids, exited);
        return false;
      }
      out.procs[i].pid = pids[i];
      out.procs[i].arrivalMs = static_cast<double>(procs[i].arrival) * unitMs;
      out.procs[i].plannedCpuMs = static_cast<double>(procs[i].burst) * unitMs;
    }
    t0 = nowNs();
    return true;
  }

  void reaped(int i, const rusage& ru) {
    exited[i] = true;
    out.procs[i].completionMs = toMs(nowNs() - t0);
    fillUsage(out.procs[i], ru);
  }

  // Blocks until child i exits.
  void waitExit(int i) {
    int st;
    rusage ru{};
    pid_t r;
    do { r = wait4(pids[i], &st, 0, &ru); } while (r < 0 && errno == EINTR);
    reaped(i, ru);
  }

  void finish() {
    out.wallMs = toMs(nowNs() - t0);
    rusage after{};
    getrusage(RUSAGE_CHILDREN, &after);
    out.childrenUserMs = tvMs(after.ru_utime) - tvMs(before.ru_utime);
    out.childrenSysMs = tvMs(after.ru_stime) - tvMs(before.ru_stime);
  }
};

}  // namespace

std::string validate(const std::vector<sched::Process>& procs, int unitMs) {
  if (procs.empty()) return "Add at least one process.";
  if (procs.size() > 16) return "Real mode supports at most 16 processes.";
  if (unitMs < 5 || unitMs > 200) return "Time unit must be between 5 and 200 ms.";
  long long cpuMs = 0, lastArrival = 0;
  for (const auto& p : procs) {
    cpuMs += static_cast<long long>(p.burst) * unitMs;
    lastArrival = std::max<long long>(lastArrival, static_cast<long long>(p.arrival) * unitMs);
  }
  if (cpuMs + lastArrival > 15000) {
    return "This workload would take more than 15 seconds of real CPU time. Lower the time unit or the burst times.";
  }
  return "";
}

Output runEnforced(const std::vector<sched::Process>& procs, const sched::Result& plan, int unitMs) {
  std::lock_guard<std::mutex> lock(gRunMutex);
  Session s;
  if (!s.start(procs, unitMs, "enforce")) return s.out;

  const int n = static_cast<int>(procs.size());
  const int64_t unitNs = static_cast<int64_t>(unitMs) * 1000000LL;

  std::vector<int> lastSlice(n, -1);
  for (size_t k = 0; k < plan.slices.size(); ++k) {
    if (plan.slices[k].proc >= 0) lastSlice[plan.slices[k].proc] = static_cast<int>(k);
  }

  // Real time drifts behind the plan (signal latency, kernel wake-ups). We keep
  // each slice's planned length and never start a slice before its planned time.
  int64_t drift = 0;
  for (size_t k = 0; k < plan.slices.size(); ++k) {
    const sched::Slice& sl = plan.slices[k];
    if (sl.proc < 0) continue;  // idle / context switch: time simply passes
    const int i = sl.proc;
    if (s.exited[i]) continue;

    sleepUntil(s.t0 + sl.start * unitNs + drift);
    const int64_t a = nowNs();
    drift = std::max<int64_t>(drift, a - (s.t0 + sl.start * unitNs));
    kill(s.pids[i], SIGCONT);
    ++s.out.signalsSent;
    if (s.out.procs[i].firstRunMs < 0) s.out.procs[i].firstRunMs = toMs(a - s.t0);

    if (static_cast<int>(k) == lastSlice[i]) {
      // Final slice: let the worker finish its remaining CPU budget.
      s.waitExit(i);
    } else {
      sleepUntil(a + (sl.end - sl.start) * unitNs);
      int st;
      rusage ru{};
      pid_t r = wait4(s.pids[i], &st, WNOHANG, &ru);
      if (r == s.pids[i]) {
        s.reaped(i, ru);
      } else {
        kill(s.pids[i], SIGSTOP);
        ++s.out.signalsSent;
        do { r = wait4(s.pids[i], &st, WUNTRACED, &ru); } while (r < 0 && errno == EINTR);
        if (r == s.pids[i] && (WIFEXITED(st) || WIFSIGNALED(st))) s.reaped(i, ru);
      }
    }
    const int64_t b = nowNs();
    drift = std::max<int64_t>(drift, b - (s.t0 + sl.end * unitNs));
    s.out.slices.push_back({i, toMs(a - s.t0), toMs(b - s.t0), false});
  }

  // Safety net: anything still alive runs to completion.
  for (int i = 0; i < n; ++i) {
    if (s.exited[i]) continue;
    const int64_t a = nowNs();
    kill(s.pids[i], SIGCONT);
    ++s.out.signalsSent;
    if (s.out.procs[i].firstRunMs < 0) s.out.procs[i].firstRunMs = toMs(a - s.t0);
    s.waitExit(i);
    s.out.slices.push_back({i, toMs(a - s.t0), toMs(nowNs() - s.t0), true});
  }

  s.finish();
  return s.out;
}

Output runNative(const std::vector<sched::Process>& procs, int unitMs) {
  std::lock_guard<std::mutex> lock(gRunMutex);
  Session s;
  if (!s.start(procs, unitMs, "native")) return s.out;

  const int n = static_cast<int>(procs.size());
  const int64_t unitNs = static_cast<int64_t>(unitMs) * 1000000LL;
  const int64_t periodNs = 1000000LL;  // sample every 1 ms
  const int64_t deadline = s.t0 + 30LL * 1000000000LL;

  std::vector<clockid_t> clocks(n);
  std::vector<bool> started(n, false), haveClock(n, false);
  std::vector<int64_t> lastCpu(n, 0);
  for (int i = 0; i < n; ++i) haveClock[i] = clock_getcpuclockid(s.pids[i], &clocks[i]) == 0;

  int alive = n;
  int owner = -2;  // -2 = no open segment
  int64_t segStart = 0, prevSample = s.t0, tick = s.t0;

  auto closeSegment = [&](int64_t at) {
    if (owner != -2 && at > segStart) s.out.slices.push_back({owner, toMs(segStart - s.t0), toMs(at - s.t0), false});
  };

  while (alive > 0) {
    const int64_t now = nowNs();
    if (now > deadline) {
      s.out.error = "Timed out waiting for the workers; they were terminated.";
      killAll(s.pids, s.exited);
      break;
    }

    for (int i = 0; i < n; ++i) {
      if (!started[i] && now >= s.t0 + procs[i].arrival * unitNs) {
        started[i] = true;
        kill(s.pids[i], SIGCONT);
        ++s.out.signalsSent;
      }
    }

    // Who used the CPU since the previous sample?
    int best = -1;
    int64_t bestDelta = 0;
    for (int i = 0; i < n; ++i) {
      if (!started[i] || s.exited[i] || !haveClock[i]) continue;
      timespec ts;
      if (clock_gettime(clocks[i], &ts) != 0) continue;
      int64_t cpu = static_cast<int64_t>(ts.tv_sec) * 1000000000LL + ts.tv_nsec;
      int64_t delta = cpu - lastCpu[i];
      lastCpu[i] = cpu;
      if (delta > 0 && s.out.procs[i].firstRunMs < 0) s.out.procs[i].firstRunMs = toMs(prevSample - s.t0);
      if (delta > bestDelta) { best = i; bestDelta = delta; }
    }
    ++s.out.samples;

    for (int i = 0; i < n; ++i) {
      if (!started[i] || s.exited[i]) continue;
      int st;
      rusage ru{};
      if (wait4(s.pids[i], &st, WNOHANG, &ru) == s.pids[i]) {
        s.reaped(i, ru);
        --alive;
        if (s.out.procs[i].firstRunMs < 0) s.out.procs[i].firstRunMs = toMs(prevSample - s.t0);
      }
    }

    const int sampleOwner = bestDelta * 4 >= (now - prevSample) ? best : -1;
    if (sampleOwner != owner) {
      closeSegment(prevSample);
      owner = sampleOwner;
      segStart = prevSample;
    }
    prevSample = now;

    tick += periodNs;
    if (tick < now) tick = now + periodNs;
    if (alive > 0) sleepUntil(tick);
  }
  closeSegment(prevSample);

  s.finish();
  return s.out;
}

json::Value systemInfo() {
  json::Value info = json::Value::object();
  utsname u{};
  if (uname(&u) == 0) {
    info["os"] = std::string(u.sysname);
    info["kernel"] = std::string(u.release);
    info["machine"] = std::string(u.machine);
    info["hostname"] = std::string(u.nodename);
  }
  info["cores"] = static_cast<int>(sysconf(_SC_NPROCESSORS_ONLN));
  info["pinnedCpu"] = pickCpu();
  info["pid"] = static_cast<int>(getpid());
  std::ifstream cpuinfo("/proc/cpuinfo");
  std::string line;
  while (std::getline(cpuinfo, line)) {
    if (line.rfind("model name", 0) == 0) {
      auto colon = line.find(':');
      if (colon != std::string::npos) {
        std::string model = line.substr(colon + 1);
        while (!model.empty() && model.front() == ' ') model.erase(model.begin());
        info["cpuModel"] = model;
      }
      break;
    }
  }
  return info;
}

}  // namespace realmode
