// Algorithm catalogue used across the UI.

export const ALGOS = [
  {
    key: 'FCFS', code: 'FCFS', short: 'FCFS', name: 'First Come, First Served', preemptive: false,
    tagline: 'Strict arrival order',
    blurb: 'Runs processes strictly in the order they arrive. Simple and predictable, but one long job can hold everyone up — the convoy effect.',
    insight: 'FCFS never preempts, so a long job at the front of the queue makes every short job behind it wait.',
    mini: [[0, 6, 0], [6, 9, 1], [9, 11, 2], [11, 14, 3]],
  },
  {
    key: 'SJF', code: 'SJF', short: 'SJF', name: 'Shortest Job First', preemptive: false,
    tagline: 'Smallest burst next',
    blurb: 'Whenever the CPU frees up, it picks the waiting process with the smallest burst. Optimal average waiting time among non-preemptive schedulers — but long jobs can starve.',
    insight: 'SJF gives the minimum average waiting time of any non-preemptive algorithm, but needs to know burst lengths in advance.',
    mini: [[0, 2, 2], [2, 5, 3], [5, 8, 1], [8, 14, 0]],
  },
  {
    key: 'SRTF', code: 'SRTF', short: 'SRTF', name: 'Shortest Remaining Time First', preemptive: true, alias: 'Preemptive SJF',
    tagline: 'Preemptive SJF',
    blurb: 'Preemptive SJF: when a process arrives with less remaining work than the running one, it takes the CPU immediately. Provably minimises average waiting time.',
    insight: 'SRTF is provably optimal for average waiting time, at the cost of extra preemptions and possible starvation of long jobs.',
    mini: [[0, 2, 0], [2, 4, 2], [4, 7, 3], [7, 10, 1], [10, 14, 0]],
  },
  {
    key: 'PRIORITY', code: 'PRI', short: 'Priority', name: 'Priority (non-preemptive)', preemptive: false,
    tagline: 'Most important next',
    blurb: 'Picks the waiting process with the highest priority. Once a process starts, it keeps the CPU until it finishes.',
    insight: 'Non-preemptive priority honours importance only at decision points — an urgent arrival still waits for the running job.',
    mini: [[0, 5, 0], [5, 7, 3], [7, 10, 1], [10, 14, 2]],
  },
  {
    key: 'PRIORITY_P', code: 'PRI·P', short: 'Priority (P)', name: 'Priority (preemptive)', preemptive: true,
    tagline: 'Urgent work interrupts',
    blurb: 'A higher-priority arrival immediately preempts the running process. Responsive for urgent work, but low-priority jobs can starve — aging fixes that.',
    insight: 'Preemptive priority can starve low-priority processes indefinitely; enabling aging gradually raises their priority while they wait.',
    mini: [[0, 2, 0], [2, 5, 3], [5, 7, 1], [7, 10, 0], [10, 14, 2]],
  },
  {
    key: 'RR', code: 'RR', short: 'Round Robin', name: 'Round Robin', preemptive: true,
    tagline: 'Fixed time slices',
    blurb: 'Every process gets a fixed time quantum in turn, then goes to the back of the queue. Excellent response time; performance hinges on the quantum size.',
    insight: 'Round Robin trades a little turnaround time for fairness and fast response. A tiny quantum adds context switches; a huge one degrades into FCFS.',
    mini: [[0, 2, 0], [2, 4, 1], [4, 6, 2], [6, 8, 0], [8, 10, 1], [10, 12, 3], [12, 14, 0]],
  },
  {
    key: 'MLFQ', code: 'MLFQ', short: 'MLFQ', name: 'Multilevel Feedback Queue', preemptive: true,
    tagline: 'Learns from behaviour',
    blurb: 'Several queues with growing time slices. Processes that burn their whole slice sink to lower queues, so short interactive jobs stay snappy without knowing bursts in advance.',
    insight: 'MLFQ approximates SJF without knowing burst times: CPU-hungry processes sink to lower queues while short jobs finish in the top queue.',
    mini: [[0, 1, 0], [1, 2, 1], [2, 3, 2], [3, 5, 0], [5, 7, 1], [7, 14, 0]],
  },
];

export const ALGO = Object.fromEntries(ALGOS.map((a) => [a.key, a]));

export const isPriority = (k) => k === 'PRIORITY' || k === 'PRIORITY_P';

export function configSummary(cfg) {
  const a = ALGO[cfg.algorithm];
  if (!a) return '';
  if (cfg.algorithm === 'RR') return `${a.short} · q = ${cfg.quantum}`;
  if (cfg.algorithm === 'MLFQ') return `MLFQ · ${cfg.mlfq.quanta.map((q) => (q ? q : 'FCFS')).join(' / ')}`;
  if (isPriority(cfg.algorithm)) return `${a.short}${cfg.aging ? ` · aging ${cfg.aging}` : ''}`;
  return a.short;
}
