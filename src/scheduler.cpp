#include "scheduler.hpp"

#include <algorithm>
#include <deque>
#include <numeric>
#include <set>
#include <stdexcept>

namespace sched {

const char* algoKey(Algo a) {
  switch (a) {
    case Algo::FCFS: return "FCFS";
    case Algo::SJF: return "SJF";
    case Algo::SRTF: return "SRTF";
    case Algo::Priority: return "PRIORITY";
    case Algo::PriorityP: return "PRIORITY_P";
    case Algo::RR: return "RR";
    case Algo::MLFQ: return "MLFQ";
  }
  return "?";
}

const char* algoName(Algo a) {
  switch (a) {
    case Algo::FCFS: return "First Come, First Served";
    case Algo::SJF: return "Shortest Job First";
    case Algo::SRTF: return "Shortest Remaining Time First";
    case Algo::Priority: return "Priority (non-preemptive)";
    case Algo::PriorityP: return "Priority (preemptive)";
    case Algo::RR: return "Round Robin";
    case Algo::MLFQ: return "Multilevel Feedback Queue";
  }
  return "?";
}

const char* eventKey(EventType e) {
  switch (e) {
    case EventType::Arrive: return "arrive";
    case EventType::Dispatch: return "dispatch";
    case EventType::Preempt: return "preempt";
    case EventType::Expire: return "expire";
    case EventType::Continue: return "continue";
    case EventType::Complete: return "complete";
    case EventType::Demote: return "demote";
    case EventType::Boost: return "boost";
    case EventType::Age: return "age";
    case EventType::Idle: return "idle";
    case EventType::Switch: return "switch";
  }
  return "?";
}

bool parseAlgo(const std::string& key, Algo& out) {
  for (Algo a : kAllAlgos) {
    if (key == algoKey(a)) { out = a; return true; }
  }
  return false;
}

bool isPriorityAlgo(Algo a) { return a == Algo::Priority || a == Algo::PriorityP; }

std::string validate(const std::vector<Process>& procs, const Config& cfg) {
  if (procs.empty()) return "Add at least one process.";
  if (procs.size() > 32) return "At most 32 processes are supported.";
  std::set<std::string> ids;
  for (const auto& p : procs) {
    if (p.id.empty()) return "Every process needs a name.";
    if (p.id.size() > 12) return "Process name '" + p.id + "' is longer than 12 characters.";
    if (!ids.insert(p.id).second) return "Process name '" + p.id + "' is used more than once.";
    if (p.arrival < 0 || p.arrival > 1000) return p.id + ": arrival time must be between 0 and 1000.";
    if (p.burst < 1 || p.burst > 200) return p.id + ": burst time must be between 1 and 200.";
    if (p.priority < 0 || p.priority > 99) return p.id + ": priority must be between 0 and 99.";
  }
  if (cfg.quantum < 1 || cfg.quantum > 50) return "Time quantum must be between 1 and 50.";
  if (cfg.contextSwitch < 0 || cfg.contextSwitch > 10) return "Context-switch time must be between 0 and 10.";
  if (cfg.agingInterval < 0 || cfg.agingInterval > 100) return "Aging interval must be between 0 and 100.";
  if (cfg.algo == Algo::MLFQ) {
    const auto& q = cfg.mlfqQuanta;
    if (q.size() < 2 || q.size() > 5) return "MLFQ needs between 2 and 5 queues.";
    for (size_t i = 0; i < q.size(); ++i) {
      bool last = i + 1 == q.size();
      if (q[i] > 50 || q[i] < (last ? 0 : 1)) return "MLFQ quantum for Q" + std::to_string(i) + " is out of range.";
    }
    if (cfg.boostPeriod < 0 || cfg.boostPeriod > 1000) return "Boost period must be between 0 and 1000.";
  }
  return "";
}

Result simulate(const std::vector<Process>& P, const Config& C) {
  const int n = static_cast<int>(P.size());
  Result R;
  R.stats.assign(n, ProcStats{});
  if (n == 0) return R;

  const bool mlfq = C.algo == Algo::MLFQ;
  const bool priorityAlgo = isPriorityAlgo(C.algo);
  const bool keyed = C.algo == Algo::SJF || C.algo == Algo::SRTF || priorityAlgo;
  const int levels = mlfq ? static_cast<int>(C.mlfqQuanta.size()) : 1;

  std::vector<int> rem(n), prio(n), level(n, 0), used(n, 0), waitTicks(n, 0);
  for (int i = 0; i < n; ++i) {
    rem[i] = P[i].burst;
    prio[i] = P[i].priority;
  }

  std::vector<int> order(n);
  std::iota(order.begin(), order.end(), 0);
  std::stable_sort(order.begin(), order.end(), [&](int a, int b) { return P[a].arrival < P[b].arrival; });

  auto higherPriority = [&](int a, int b) { return C.lowerIsHigher ? a < b : a > b; };
  // True when process a should be served before process b.
  auto preferred = [&](int a, int b) {
    if (C.algo == Algo::SJF || C.algo == Algo::SRTF) {
      if (rem[a] != rem[b]) return rem[a] < rem[b];
    } else if (priorityAlgo) {
      if (prio[a] != prio[b]) return higherPriority(prio[a], prio[b]);
    }
    if (P[a].arrival != P[b].arrival) return P[a].arrival < P[b].arrival;
    return a < b;
  };

  std::vector<std::deque<int>> Q(levels);
  int t = 0, next = 0, done = 0;
  int running = -1, sliceUsed = 0, lastRan = -1;
  int switchTo = -1, switchLeft = 0;
  bool idleLogged = false;

  auto event = [&](EventType type, int proc, int a = 0, int b = 0) { R.events.push_back({t, type, proc, a, b}); };

  auto addSlice = [&](int proc, int lv) {
    if (!R.slices.empty()) {
      Slice& s = R.slices.back();
      if (s.proc == proc && s.level == lv && s.end == t) { ++s.end; return; }
    }
    R.slices.push_back({proc, t, t + 1, lv});
  };

  auto bestIn = [&](const std::deque<int>& q) {
    int best = -1;
    for (int i : q) if (best == -1 || preferred(i, best)) best = i;
    return best;
  };

  auto snapshot = [&]() {
    Snapshot s;
    s.time = t;
    s.running = running;
    s.switching = switchTo;
    for (const auto& q : Q) {
      std::vector<int> v(q.begin(), q.end());
      if (keyed) std::stable_sort(v.begin(), v.end(), preferred);
      s.queues.push_back(std::move(v));
    }
    s.remaining = rem;
    if (priorityAlgo) s.priority = prio;
    if (mlfq) s.level = level;
    R.snapshots.push_back(std::move(s));
  };

  // Upper bound on simulated time: every unit of work, every possible switch and every gap.
  long long bound = 10;
  for (const auto& p : P) bound += p.arrival + static_cast<long long>(p.burst) * (1 + C.contextSwitch);

  while (done < n) {
    if (t > bound) throw std::runtime_error("simulation did not converge");

    // 1. Admit every process that has arrived by time t.
    while (next < n && P[order[next]].arrival <= t) {
      int i = order[next++];
      Q[0].push_back(i);
      event(EventType::Arrive, i);
    }

    // 2. MLFQ periodic priority boost.
    if (mlfq && C.boostPeriod > 0 && t > 0 && t % C.boostPeriod == 0) {
      for (int L = 1; L < levels; ++L) {
        for (int i : Q[L]) Q[0].push_back(i);
        Q[L].clear();
      }
      for (int i = 0; i < n; ++i) { level[i] = 0; used[i] = 0; }
      event(EventType::Boost, -1);
    }

    // 3. Should the running process give up the CPU?
    if (running != -1) {
      const int r = running;
      switch (C.algo) {
        case Algo::SRTF: {
          int best = bestIn(Q[0]);
          if (best != -1 && rem[best] < rem[r]) {
            event(EventType::Preempt, r, best);
            Q[0].push_back(r);
            running = -1;
            ++R.preemptions;
          }
          break;
        }
        case Algo::PriorityP: {
          int best = bestIn(Q[0]);
          if (best != -1 && higherPriority(prio[best], prio[r])) {
            event(EventType::Preempt, r, best);
            Q[0].push_back(r);
            running = -1;
            ++R.preemptions;
          }
          break;
        }
        case Algo::RR: {
          if (sliceUsed >= C.quantum) {
            if (!Q[0].empty()) {
              event(EventType::Expire, r);
              Q[0].push_back(r);
              running = -1;
              ++R.preemptions;
            } else {
              event(EventType::Continue, r);
              sliceUsed = 0;
            }
          }
          break;
        }
        case Algo::MLFQ: {
          const int L = level[r];
          const int quantum = C.mlfqQuanta[L];
          if (quantum > 0 && used[r] >= quantum) {
            if (L + 1 < levels) {
              level[r] = L + 1;
              event(EventType::Demote, r, L, L + 1);
            }
            used[r] = 0;
            sliceUsed = 0;
            const int nl = level[r];
            bool competitor = false;
            for (int k = 0; k <= nl; ++k) competitor = competitor || !Q[k].empty();
            if (competitor) {
              event(EventType::Expire, r, nl);
              Q[nl].push_back(r);
              running = -1;
              ++R.preemptions;
            } else if (L + 1 >= levels) {
              event(EventType::Continue, r);
            }
          } else {
            bool higherWaiting = false;
            for (int k = 0; k < L; ++k) higherWaiting = higherWaiting || !Q[k].empty();
            if (higherWaiting) {
              int by = -1;
              for (int k = 0; k < L && by == -1; ++k) if (!Q[k].empty()) by = Q[k].front();
              event(EventType::Preempt, r, by);
              Q[L].push_back(r);
              running = -1;
              ++R.preemptions;
            }
          }
          break;
        }
        default: break;  // FCFS, SJF and non-preemptive priority never preempt.
      }
    }

    // 4. Dispatch a new process if the CPU is free.
    if (running == -1 && switchTo == -1) {
      int pick = -1;
      if (mlfq) {
        for (int L = 0; L < levels && pick == -1; ++L) {
          if (!Q[L].empty()) { pick = Q[L].front(); Q[L].pop_front(); }
        }
      } else if (keyed) {
        auto it = std::min_element(Q[0].begin(), Q[0].end(), preferred);
        if (it != Q[0].end()) { pick = *it; Q[0].erase(it); }
      } else if (!Q[0].empty()) {
        pick = Q[0].front();
        Q[0].pop_front();
      }

      if (pick != -1) {
        const bool change = lastRan != -1 && pick != lastRan;
        if (change) ++R.contextSwitches;
        waitTicks[pick] = 0;
        if (change && C.contextSwitch > 0) {
          switchTo = pick;
          switchLeft = C.contextSwitch;
          event(EventType::Switch, pick, lastRan);
        } else {
          running = pick;
          sliceUsed = 0;
          event(EventType::Dispatch, pick);
        }
        idleLogged = false;
      } else if (!idleLogged) {
        event(EventType::Idle, -1);
        idleLogged = true;
      }
    }

    snapshot();

    // 5. Execute one tick.
    if (switchTo != -1) {
      addSlice(kSwitch, 0);
      ++R.switchTime;
      --switchLeft;
    } else if (running != -1) {
      const int r = running;
      if (R.stats[r].firstRun < 0) R.stats[r].firstRun = t;
      addSlice(r, mlfq ? level[r] : 0);
      --rem[r];
      ++sliceUsed;
      ++used[r];
      lastRan = r;
      ++R.busyTime;
    } else {
      addSlice(kIdle, 0);
      ++R.idleTime;
    }

    // Processes that sat in the ready queue during this tick age.
    std::vector<int> aged;
    if (priorityAlgo && C.agingInterval > 0) {
      for (int i : Q[0]) {
        if (++waitTicks[i] >= C.agingInterval) {
          waitTicks[i] = 0;
          int np = C.lowerIsHigher ? std::max(0, prio[i] - 1) : std::min(99, prio[i] + 1);
          if (np != prio[i]) aged.push_back(i);
          prio[i] = np;
        }
      }
    }

    ++t;

    // 6. End-of-tick bookkeeping.
    if (running != -1 && rem[running] == 0) {
      const int r = running;
      R.stats[r].completion = t;
      ++done;
      running = -1;
      event(EventType::Complete, r);
    }
    if (switchTo != -1 && switchLeft == 0) {
      running = switchTo;
      switchTo = -1;
      sliceUsed = 0;
      event(EventType::Dispatch, running);
    }
    for (int i : aged) {
      int old = C.lowerIsHigher ? prio[i] + 1 : prio[i] - 1;
      event(EventType::Age, i, old, prio[i]);
    }
  }

  // Final state so playback can show "all done" at t = makespan.
  snapshot();

  R.makespan = t;
  double sumW = 0, sumT = 0, sumR = 0;
  for (int i = 0; i < n; ++i) {
    ProcStats& s = R.stats[i];
    s.turnaround = s.completion - P[i].arrival;
    s.waiting = s.turnaround - P[i].burst;
    s.response = s.firstRun - P[i].arrival;
    sumW += s.waiting;
    sumT += s.turnaround;
    sumR += s.response;
    R.maxWaiting = std::max(R.maxWaiting, s.waiting);
  }
  R.avgWaiting = sumW / n;
  R.avgTurnaround = sumT / n;
  R.avgResponse = sumR / n;
  if (R.makespan > 0) {
    R.cpuUtilization = 100.0 * R.busyTime / R.makespan;
    R.throughput = static_cast<double>(n) / R.makespan;
  }
  return R;
}

}  // namespace sched
