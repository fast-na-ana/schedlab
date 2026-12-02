// Built-in workloads. Each process: [id, arrival, burst, priority].

export const PRESETS = [
  {
    key: 'classic', name: 'Textbook classic', icon: 'book', algorithm: 'SRTF',
    desc: 'Five processes with staggered arrivals — every algorithm produces a different schedule.',
    processes: [['P1', 0, 7, 3], ['P2', 2, 4, 1], ['P3', 4, 1, 4], ['P4', 5, 4, 2], ['P5', 6, 3, 5]],
  },
  {
    key: 'convoy', name: 'Convoy effect', icon: 'queue', algorithm: 'FCFS',
    desc: 'A long CPU-bound job arrives first; short jobs pile up behind it under FCFS.',
    processes: [['P1', 0, 18, 2], ['P2', 1, 3, 1], ['P3', 2, 2, 3], ['P4', 3, 4, 2], ['P5', 4, 1, 4]],
  },
  {
    key: 'same', name: 'All arrive at once', icon: 'clock', algorithm: 'SJF',
    desc: 'Silberschatz’s SJF example: four jobs ready at t = 0. SJF waits 7 on average, FCFS 10.25.',
    processes: [['P1', 0, 6, 2], ['P2', 0, 8, 1], ['P3', 0, 7, 3], ['P4', 0, 3, 4]],
  },
  {
    key: 'rr', name: 'Round Robin exam', icon: 'restart', algorithm: 'RR', quantum: 2,
    desc: 'The classic exam question: five processes, quantum 2, arrivals one unit apart.',
    processes: [['P1', 0, 5, 3], ['P2', 1, 3, 1], ['P3', 2, 1, 4], ['P4', 3, 2, 2], ['P5', 4, 3, 5]],
  },
  {
    key: 'starve', name: 'Priority starvation', icon: 'alert', algorithm: 'PRIORITY_P',
    desc: 'Urgent jobs keep arriving, pushing a low-priority job back. Turn on aging to rescue it.',
    processes: [['P1', 0, 8, 7], ['P2', 1, 3, 1], ['P3', 3, 3, 2], ['P4', 5, 3, 1], ['P5', 7, 3, 2], ['P6', 9, 3, 1]],
  },
  {
    key: 'mlfq', name: 'Interactive vs batch', icon: 'layers', algorithm: 'MLFQ',
    desc: 'Short interactive bursts among long batch jobs — MLFQ keeps the short ones snappy.',
    processes: [['B1', 0, 14, 3], ['I1', 1, 2, 1], ['I2', 3, 1, 1], ['B2', 4, 10, 3], ['I3', 6, 2, 1], ['I4', 10, 1, 1]],
  },
  {
    key: 'gaps', name: 'Idle gaps', icon: 'idle', algorithm: 'FCFS',
    desc: 'Arrivals spread out in time, so the CPU sits idle between bursts.',
    processes: [['P1', 0, 3, 2], ['P2', 5, 2, 1], ['P3', 6, 4, 3], ['P4', 13, 2, 2]],
  },
  {
    key: 'busy', name: 'Busy server', icon: 'activity', algorithm: 'RR', quantum: 3,
    desc: 'Ten processes with mixed bursts — a stress test for comparing every algorithm.',
    processes: [['P1', 0, 9, 4], ['P2', 1, 2, 2], ['P3', 2, 6, 5], ['P4', 3, 1, 1], ['P5', 5, 8, 3], ['P6', 6, 3, 2], ['P7', 8, 5, 6], ['P8', 9, 2, 1], ['P9', 11, 7, 4], ['P10', 12, 4, 3]],
  },
];

export const PRESET = Object.fromEntries(PRESETS.map((p) => [p.key, p]));
