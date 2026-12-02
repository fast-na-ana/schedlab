// SchedLab scheduling engine.
//
// A discrete-time simulator: the CPU is advanced one time unit ("tick") at a
// time, which models every algorithm uniformly and exactly for integer inputs.
//
// Conventions (documented in the UI as well):
//  * Ties are broken by earlier arrival, then by input order.
//  * Round Robin: processes arriving at time t join the ready queue before a
//    process whose quantum expires at time t is put back.
//  * SRTF / preemptive priority only preempt on a strictly better candidate.
//  * A context switch is counted whenever the CPU moves to a different
//    process than the one that ran last; an optional overhead (in time units)
//    can be charged for every switch.
//  * MLFQ: new processes enter Q0. Using up a level's quantum demotes the
//    process one level (time used at a level is kept across preemptions).
//    A process in a lower queue is preempted when a higher queue becomes
//    non-empty. The last level is FCFS when its quantum is 0, otherwise RR.
//    An optional periodic boost moves every process back to Q0.
#pragma once

#include <string>
#include <vector>

namespace sched {

enum class Algo { FCFS, SJF, SRTF, Priority, PriorityP, RR, MLFQ };

constexpr Algo kAllAlgos[] = {Algo::FCFS,     Algo::SJF, Algo::SRTF, Algo::Priority,
                              Algo::PriorityP, Algo::RR,  Algo::MLFQ};

struct Process {
  std::string id;
  int arrival = 0;
  int burst = 1;
  int priority = 0;
};

struct Config {
  Algo algo = Algo::FCFS;
  int quantum = 2;
  int contextSwitch = 0;
  bool lowerIsHigher = true;  // priority: smaller number = more important
  int agingInterval = 0;      // priority algorithms: 0 disables aging
  std::vector<int> mlfqQuanta{2, 4, 0};
  int boostPeriod = 0;        // MLFQ: 0 disables periodic boost
};

constexpr int kIdle = -1;
constexpr int kSwitch = -2;

struct Slice {
  int proc;   // process index, kIdle or kSwitch
  int start;
  int end;
  int level;  // MLFQ queue level the process ran at (0 otherwise)
};

enum class EventType { Arrive, Dispatch, Preempt, Expire, Continue, Complete, Demote, Boost, Age, Idle, Switch };

struct Event {
  int time;
  EventType type;
  int proc;
  int a = 0;  // extra data (e.g. preempting process, old level / priority)
  int b = 0;  // extra data (e.g. new level / priority)
};

struct Snapshot {
  int time;
  int running;    // process on the CPU during [time, time+1), or -1
  int switching;  // process being switched in, or -1
  std::vector<std::vector<int>> queues;  // ready queues in service order
  std::vector<int> remaining;
  std::vector<int> priority;  // effective priority (aging)
  std::vector<int> level;     // MLFQ level
};

struct ProcStats {
  int completion = 0;
  int turnaround = 0;
  int waiting = 0;
  int response = 0;
  int firstRun = -1;
};

struct Result {
  std::vector<Slice> slices;
  std::vector<Event> events;
  std::vector<Snapshot> snapshots;
  std::vector<ProcStats> stats;
  double avgWaiting = 0;
  double avgTurnaround = 0;
  double avgResponse = 0;
  double cpuUtilization = 0;  // percent of [0, makespan] spent running processes
  double throughput = 0;      // processes per time unit
  int makespan = 0;
  int busyTime = 0;
  int idleTime = 0;
  int switchTime = 0;
  int contextSwitches = 0;
  int preemptions = 0;
  int maxWaiting = 0;
};

const char* algoKey(Algo a);
const char* algoName(Algo a);
const char* eventKey(EventType e);
bool parseAlgo(const std::string& key, Algo& out);
bool isPriorityAlgo(Algo a);

// Returns an empty string when the input is valid, otherwise a human readable error.
std::string validate(const std::vector<Process>& procs, const Config& cfg);

Result simulate(const std::vector<Process>& procs, const Config& cfg);

}  // namespace sched
