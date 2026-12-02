// Textbook cases for the scheduling engine (Silberschatz et al. + classic exam problems).
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "scheduler.hpp"

using namespace sched;

static int failures = 0;

static void expectNear(const std::string& name, double got, double want) {
  bool ok = std::fabs(got - want) < 1e-6;
  std::printf("  %s %-52s got %-8.4g want %.4g\n", ok ? "\033[32m✓\033[0m" : "\033[31m✗\033[0m", name.c_str(), got, want);
  if (!ok) ++failures;
}

static void expectCompletions(const std::string& name, const Result& r, const std::vector<int>& want) {
  bool ok = r.stats.size() == want.size();
  for (size_t i = 0; ok && i < want.size(); ++i) ok = r.stats[i].completion == want[i];
  std::printf("  %s %-52s\n", ok ? "\033[32m✓\033[0m" : "\033[31m✗\033[0m", (name + " completion times").c_str());
  if (!ok) {
    ++failures;
    for (const auto& s : r.stats) std::printf("      got %d\n", s.completion);
  }
}

static Result run(Algo a, const std::vector<Process>& p, Config c = {}) {
  c.algo = a;
  std::string err = validate(p, c);
  if (!err.empty()) { std::printf("invalid: %s\n", err.c_str()); ++failures; }
  return simulate(p, c);
}

int main() {
  std::printf("\nSchedLab engine tests\n\n");

  std::vector<Process> convoy{{"P1", 0, 24, 0}, {"P2", 0, 3, 0}, {"P3", 0, 3, 0}};
  expectNear("FCFS convoy: avg waiting", run(Algo::FCFS, convoy).avgWaiting, 17.0);

  Config rr4;
  rr4.quantum = 4;
  Result rr = run(Algo::RR, convoy, rr4);
  expectNear("RR q=4: avg waiting", rr.avgWaiting, 17.0 / 3.0);
  expectCompletions("RR q=4", rr, {30, 7, 10});

  std::vector<Process> sjf{{"P1", 0, 6, 0}, {"P2", 0, 8, 0}, {"P3", 0, 7, 0}, {"P4", 0, 3, 0}};
  expectNear("SJF all at t=0: avg waiting", run(Algo::SJF, sjf).avgWaiting, 7.0);

  std::vector<Process> srtf{{"P1", 0, 8, 0}, {"P2", 1, 4, 0}, {"P3", 2, 9, 0}, {"P4", 3, 5, 0}};
  Result s = run(Algo::SRTF, srtf);
  expectNear("SRTF Silberschatz: avg waiting", s.avgWaiting, 6.5);
  expectCompletions("SRTF Silberschatz", s, {17, 5, 26, 10});
  expectNear("SJF (non-preemptive) same input: avg waiting", run(Algo::SJF, srtf).avgWaiting, 7.75);

  std::vector<Process> prio{{"P1", 0, 10, 3}, {"P2", 0, 1, 1}, {"P3", 0, 2, 4}, {"P4", 0, 1, 5}, {"P5", 0, 5, 2}};
  expectNear("Priority Silberschatz: avg waiting", run(Algo::Priority, prio).avgWaiting, 8.2);

  std::vector<Process> exam{{"P1", 0, 5, 0}, {"P2", 1, 3, 0}, {"P3", 2, 1, 0}, {"P4", 3, 2, 0}, {"P5", 4, 3, 0}};
  Config rr2;
  rr2.quantum = 2;
  Result e = run(Algo::RR, exam, rr2);
  expectCompletions("RR q=2 with arrivals", e, {13, 12, 5, 9, 14});
  expectNear("RR q=2 with arrivals: avg waiting", e.avgWaiting, 5.8);
  expectNear("RR q=2 with arrivals: avg turnaround", e.avgTurnaround, 8.6);

  std::vector<Process> pp{{"P1", 0, 5, 3}, {"P2", 1, 3, 1}, {"P3", 2, 2, 2}};
  Result p = run(Algo::PriorityP, pp);
  expectCompletions("Preemptive priority", p, {10, 4, 6});

  // Context switch overhead adds one unit per switch between different processes.
  Config cs;
  cs.contextSwitch = 1;
  Result f = run(Algo::FCFS, convoy, cs);
  expectNear("FCFS with 1-unit context switch: makespan", f.makespan, 32);
  expectNear("FCFS with 1-unit context switch: switches", f.contextSwitches, 2);

  // MLFQ: a long job is demoted, short arrivals preempt it.
  std::vector<Process> m{{"A", 0, 10, 0}, {"B", 3, 2, 0}};
  Config mc;
  mc.mlfqQuanta = {2, 4, 0};
  Result ml = run(Algo::MLFQ, m, mc);
  expectCompletions("MLFQ demotion + preemption", ml, {12, 5});

  // Idle gap at the start and between processes.
  std::vector<Process> gaps{{"P1", 2, 3, 0}, {"P2", 8, 2, 0}};
  Result g = run(Algo::FCFS, gaps);
  expectNear("Idle gaps: idle time", g.idleTime, 5);
  expectNear("Idle gaps: CPU utilization", g.cpuUtilization, 50.0);

  // Aging lets a starving low-priority process eventually win.
  std::vector<Process> starve{{"L", 0, 4, 9}, {"H1", 0, 3, 1}, {"H2", 3, 3, 1}, {"H3", 6, 3, 1}, {"H4", 9, 3, 1}};
  Config ag;
  ag.agingInterval = 1;
  Result noAge = run(Algo::PriorityP, starve);
  Result withAge = run(Algo::PriorityP, starve, ag);
  std::printf("  %s %-52s %d -> %d\n", withAge.stats[0].completion < noAge.stats[0].completion ? "\033[32m✓\033[0m" : "\033[31m✗\033[0m",
              "Aging finishes the starving process earlier", noAge.stats[0].completion, withAge.stats[0].completion);
  if (!(withAge.stats[0].completion < noAge.stats[0].completion)) ++failures;

  std::printf("\n%s\n\n", failures ? "\033[31mSome tests failed.\033[0m" : "\033[32mAll tests passed.\033[0m");
  return failures ? 1 : 0;
}
