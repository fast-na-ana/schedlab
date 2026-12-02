// Real-process mode: runs a workload as actual Linux child processes.
//
//  * enforce: SchedLab acts as a user-space scheduler. Every process is a
//    fork()ed CPU-bound worker that starts stopped. The planned schedule from
//    the simulator is replayed with SIGCONT / SIGSTOP, and each child's real
//    resource usage is collected with wait4() / getrusage().
//  * native: the children are released at their arrival times and the Linux
//    kernel's own scheduler decides who runs. Each child's CPU clock is
//    sampled every millisecond to reconstruct the observed timeline.
//
// All workers are pinned to a single CPU so they genuinely compete for it.
#pragma once

#include <string>
#include <vector>

#include "json.hpp"
#include "scheduler.hpp"

namespace realmode {

struct ProcOut {
  int pid = -1;
  double arrivalMs = 0;
  double plannedCpuMs = 0;
  double userMs = 0;
  double sysMs = 0;
  long voluntarySwitches = 0;
  long involuntarySwitches = 0;
  long maxRssKb = 0;
  long minorFaults = 0;
  double firstRunMs = -1;
  double completionMs = -1;
};

struct SliceOut {
  int proc;  // process index, or -1 for idle
  double startMs;
  double endMs;
  bool overrun = false;
};

struct Output {
  std::string mode;
  int unitMs = 0;
  int cpu = -1;
  double wallMs = 0;
  double childrenUserMs = 0;
  double childrenSysMs = 0;
  int signalsSent = 0;
  int samples = 0;
  std::vector<ProcOut> procs;
  std::vector<SliceOut> slices;
  std::string error;
};

// Validates limits for real execution; empty string when OK.
std::string validate(const std::vector<sched::Process>& procs, int unitMs);

Output runEnforced(const std::vector<sched::Process>& procs, const sched::Result& plan, int unitMs);
Output runNative(const std::vector<sched::Process>& procs, int unitMs);

json::Value systemInfo();

}  // namespace realmode
