// JavaScript port of src/scheduler.cpp, used only by the static (GitHub Pages) build,
// where there is no C++ server. It mirrors the C++ engine step for step and is checked
// against it by tests/compare_engines.mjs. The native server always uses the C++ engine.

export const ALGO_KEYS = ['FCFS', 'SJF', 'SRTF', 'PRIORITY', 'PRIORITY_P', 'RR', 'MLFQ'];

const NAMES = {
  FCFS: 'First Come, First Served',
  SJF: 'Shortest Job First',
  SRTF: 'Shortest Remaining Time First',
  PRIORITY: 'Priority (non-preemptive)',
  PRIORITY_P: 'Priority (preemptive)',
  RR: 'Round Robin',
  MLFQ: 'Multilevel Feedback Queue',
};

const isPriorityAlgo = (a) => a === 'PRIORITY' || a === 'PRIORITY_P';

export function validate(procs, cfg) {
  if (!procs.length) return 'Add at least one process.';
  if (procs.length > 32) return 'At most 32 processes are supported.';
  const ids = new Set();
  for (const p of procs) {
    if (!p.id) return 'Every process needs a name.';
    if (p.id.length > 12) return `Process name '${p.id}' is longer than 12 characters.`;
    if (ids.has(p.id)) return `Process name '${p.id}' is used more than once.`;
    ids.add(p.id);
    if (p.arrival < 0 || p.arrival > 1000) return `${p.id}: arrival time must be between 0 and 1000.`;
    if (p.burst < 1 || p.burst > 200) return `${p.id}: burst time must be between 1 and 200.`;
    if (p.priority < 0 || p.priority > 99) return `${p.id}: priority must be between 0 and 99.`;
  }
  if (cfg.quantum < 1 || cfg.quantum > 50) return 'Time quantum must be between 1 and 50.';
  if (cfg.contextSwitch < 0 || cfg.contextSwitch > 10) return 'Context-switch time must be between 0 and 10.';
  if (cfg.agingInterval < 0 || cfg.agingInterval > 100) return 'Aging interval must be between 0 and 100.';
  if (cfg.algo === 'MLFQ') {
    const q = cfg.mlfqQuanta;
    if (q.length < 2 || q.length > 5) return 'MLFQ needs between 2 and 5 queues.';
    for (let i = 0; i < q.length; i++) {
      const last = i + 1 === q.length;
      if (q[i] > 50 || q[i] < (last ? 0 : 1)) return `MLFQ quantum for Q${i} is out of range.`;
    }
    if (cfg.boostPeriod < 0 || cfg.boostPeriod > 1000) return 'Boost period must be between 0 and 1000.';
  }
  return '';
}

export function simulate(P, C) {
  const n = P.length;
  const R = {
    slices: [], events: [], snapshots: [],
    stats: P.map(() => ({ completion: 0, turnaround: 0, waiting: 0, response: 0, firstRun: -1 })),
    avgWaiting: 0, avgTurnaround: 0, avgResponse: 0, cpuUtilization: 0, throughput: 0,
    makespan: 0, busyTime: 0, idleTime: 0, switchTime: 0, contextSwitches: 0, preemptions: 0, maxWaiting: 0,
  };
  if (!n) return R;

  const mlfq = C.algo === 'MLFQ';
  const priorityAlgo = isPriorityAlgo(C.algo);
  const keyed = C.algo === 'SJF' || C.algo === 'SRTF' || priorityAlgo;
  const levels = mlfq ? C.mlfqQuanta.length : 1;

  const rem = P.map((p) => p.burst);
  const prio = P.map((p) => p.priority);
  const level = new Array(n).fill(0);
  const used = new Array(n).fill(0);
  const waitTicks = new Array(n).fill(0);
  const order = [...Array(n).keys()].sort((a, b) => P[a].arrival - P[b].arrival || a - b);

  const higherPriority = (a, b) => (C.lowerIsHigher ? a < b : a > b);
  const preferred = (a, b) => {
    if (C.algo === 'SJF' || C.algo === 'SRTF') {
      if (rem[a] !== rem[b]) return rem[a] < rem[b];
    } else if (priorityAlgo) {
      if (prio[a] !== prio[b]) return higherPriority(prio[a], prio[b]);
    }
    if (P[a].arrival !== P[b].arrival) return P[a].arrival < P[b].arrival;
    return a < b;
  };
  const cmp = (a, b) => (preferred(a, b) ? -1 : preferred(b, a) ? 1 : 0);

  const Q = Array.from({ length: levels }, () => []);
  let t = 0, next = 0, done = 0;
  let running = -1, sliceUsed = 0, lastRan = -1;
  let switchTo = -1, switchLeft = 0;
  let idleLogged = false;

  const event = (type, p, a = 0, b = 0) => R.events.push({ t, type, p, a, b });
  const addSlice = (p, l) => {
    const s = R.slices[R.slices.length - 1];
    if (s && s.p === p && s.l === l && s.e === t) { s.e++; return; }
    R.slices.push({ p, s: t, e: t + 1, l });
  };
  const bestIn = (q) => {
    let best = -1;
    for (const i of q) if (best === -1 || preferred(i, best)) best = i;
    return best;
  };
  const snapshot = () => {
    const s = { t, run: running, sw: switchTo, q: Q.map((q) => (keyed ? [...q].sort(cmp) : [...q])), rem: [...rem] };
    if (priorityAlgo) s.pr = [...prio];
    if (mlfq) s.lv = [...level];
    R.snapshots.push(s);
  };

  let bound = 10;
  for (const p of P) bound += p.arrival + p.burst * (1 + C.contextSwitch);

  while (done < n) {
    if (t > bound) throw new Error('simulation did not converge');

    // 1. Admit every process that has arrived by time t.
    while (next < n && P[order[next]].arrival <= t) {
      const i = order[next++];
      Q[0].push(i);
      event('arrive', i);
    }

    // 2. MLFQ periodic priority boost.
    if (mlfq && C.boostPeriod > 0 && t > 0 && t % C.boostPeriod === 0) {
      for (let L = 1; L < levels; L++) {
        Q[0].push(...Q[L]);
        Q[L] = [];
      }
      level.fill(0);
      used.fill(0);
      event('boost', -1);
    }

    // 3. Should the running process give up the CPU?
    if (running !== -1) {
      const r = running;
      if (C.algo === 'SRTF') {
        const best = bestIn(Q[0]);
        if (best !== -1 && rem[best] < rem[r]) {
          event('preempt', r, best);
          Q[0].push(r);
          running = -1;
          R.preemptions++;
        }
      } else if (C.algo === 'PRIORITY_P') {
        const best = bestIn(Q[0]);
        if (best !== -1 && higherPriority(prio[best], prio[r])) {
          event('preempt', r, best);
          Q[0].push(r);
          running = -1;
          R.preemptions++;
        }
      } else if (C.algo === 'RR') {
        if (sliceUsed >= C.quantum) {
          if (Q[0].length) {
            event('expire', r);
            Q[0].push(r);
            running = -1;
            R.preemptions++;
          } else {
            event('continue', r);
            sliceUsed = 0;
          }
        }
      } else if (C.algo === 'MLFQ') {
        const L = level[r];
        const quantum = C.mlfqQuanta[L];
        if (quantum > 0 && used[r] >= quantum) {
          if (L + 1 < levels) {
            level[r] = L + 1;
            event('demote', r, L, L + 1);
          }
          used[r] = 0;
          sliceUsed = 0;
          const nl = level[r];
          let competitor = false;
          for (let k = 0; k <= nl; k++) competitor = competitor || Q[k].length > 0;
          if (competitor) {
            event('expire', r, nl);
            Q[nl].push(r);
            running = -1;
            R.preemptions++;
          } else if (L + 1 >= levels) {
            event('continue', r);
          }
        } else {
          let by = -1;
          for (let k = 0; k < L && by === -1; k++) if (Q[k].length) by = Q[k][0];
          if (by !== -1) {
            event('preempt', r, by);
            Q[L].push(r);
            running = -1;
            R.preemptions++;
          }
        }
      }
    }

    // 4. Dispatch a new process if the CPU is free.
    if (running === -1 && switchTo === -1) {
      let pick = -1;
      if (mlfq) {
        for (let L = 0; L < levels && pick === -1; L++) if (Q[L].length) pick = Q[L].shift();
      } else if (keyed) {
        if (Q[0].length) {
          let bi = 0;
          for (let k = 1; k < Q[0].length; k++) if (preferred(Q[0][k], Q[0][bi])) bi = k;
          pick = Q[0].splice(bi, 1)[0];
        }
      } else if (Q[0].length) {
        pick = Q[0].shift();
      }

      if (pick !== -1) {
        const change = lastRan !== -1 && pick !== lastRan;
        if (change) R.contextSwitches++;
        waitTicks[pick] = 0;
        if (change && C.contextSwitch > 0) {
          switchTo = pick;
          switchLeft = C.contextSwitch;
          event('switch', pick, lastRan);
        } else {
          running = pick;
          sliceUsed = 0;
          event('dispatch', pick);
        }
        idleLogged = false;
      } else if (!idleLogged) {
        event('idle', -1);
        idleLogged = true;
      }
    }

    snapshot();

    // 5. Execute one tick.
    if (switchTo !== -1) {
      addSlice(-2, 0);
      R.switchTime++;
      switchLeft--;
    } else if (running !== -1) {
      const r = running;
      if (R.stats[r].firstRun < 0) R.stats[r].firstRun = t;
      addSlice(r, mlfq ? level[r] : 0);
      rem[r]--;
      sliceUsed++;
      used[r]++;
      lastRan = r;
      R.busyTime++;
    } else {
      addSlice(-1, 0);
      R.idleTime++;
    }

    // Processes that sat in the ready queue during this tick age.
    const aged = [];
    if (priorityAlgo && C.agingInterval > 0) {
      for (const i of Q[0]) {
        if (++waitTicks[i] >= C.agingInterval) {
          waitTicks[i] = 0;
          const np = C.lowerIsHigher ? Math.max(0, prio[i] - 1) : Math.min(99, prio[i] + 1);
          if (np !== prio[i]) aged.push(i);
          prio[i] = np;
        }
      }
    }

    t++;

    // 6. End-of-tick bookkeeping.
    if (running !== -1 && rem[running] === 0) {
      const r = running;
      R.stats[r].completion = t;
      done++;
      running = -1;
      event('complete', r);
    }
    if (switchTo !== -1 && switchLeft === 0) {
      running = switchTo;
      switchTo = -1;
      sliceUsed = 0;
      event('dispatch', running);
    }
    for (const i of aged) event('age', i, C.lowerIsHigher ? prio[i] + 1 : prio[i] - 1, prio[i]);
  }

  snapshot();

  R.makespan = t;
  let sumW = 0, sumT = 0, sumR = 0;
  P.forEach((p, i) => {
    const s = R.stats[i];
    s.turnaround = s.completion - p.arrival;
    s.waiting = s.turnaround - p.burst;
    s.response = s.firstRun - p.arrival;
    sumW += s.waiting;
    sumT += s.turnaround;
    sumR += s.response;
    R.maxWaiting = Math.max(R.maxWaiting, s.waiting);
  });
  R.avgWaiting = sumW / n;
  R.avgTurnaround = sumT / n;
  R.avgResponse = sumR / n;
  if (R.makespan > 0) {
    R.cpuUtilization = (100 * R.busyTime) / R.makespan;
    R.throughput = n / R.makespan;
  }
  return R;
}

/* ───────── request parsing and result shaping (mirrors src/main.cpp) ───────── */

const toInt = (v, def) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def);

/** Parses an API body into {procs, cfg}; returns {error} when invalid. */
export function parseWorkload(body) {
  if (!Array.isArray(body?.processes)) return { error: "Missing 'processes' array." };
  const procs = body.processes.map((p) => ({
    id: String(p?.id ?? '').trim(),
    arrival: toInt(p?.arrival, -1),
    burst: toInt(p?.burst, -1),
    priority: toInt(p?.priority, 0),
  }));
  const c = body.config || {};
  const algo = typeof c.algorithm === 'string' ? c.algorithm : 'FCFS';
  if (!ALGO_KEYS.includes(algo)) return { error: `Unknown algorithm '${algo}'.` };
  const m = c.mlfq || {};
  const cfg = {
    algo,
    quantum: toInt(c.quantum, 2),
    contextSwitch: toInt(c.contextSwitch, 0),
    lowerIsHigher: c.priorityOrder !== 'high',
    agingInterval: toInt(c.aging, 0),
    mlfqQuanta: Array.isArray(m.quanta) ? m.quanta.map((q) => toInt(q, -1)) : [2, 4, 0],
    boostPeriod: toInt(m.boost, 0),
  };
  const error = validate(procs, cfg);
  return error ? { error } : { procs, cfg };
}

function configJson(cfg) {
  return {
    algorithm: cfg.algo,
    quantum: cfg.quantum,
    contextSwitch: cfg.contextSwitch,
    priorityOrder: cfg.lowerIsHigher ? 'low' : 'high',
    aging: cfg.agingInterval,
    mlfq: { quanta: [...cfg.mlfqQuanta], boost: cfg.boostPeriod },
  };
}

/** Runs one algorithm and returns the same JSON shape as POST /api/simulate. */
export function runResult(procs, cfg, full = true) {
  const t0 = performance.now();
  const R = simulate(procs, cfg);
  const computeUs = (performance.now() - t0) * 1000;
  const out = {
    algorithm: cfg.algo,
    name: NAMES[cfg.algo],
    config: configJson(cfg),
    slices: R.slices,
    processes: procs.map((p, i) => ({ id: p.id, arrival: p.arrival, burst: p.burst, priority: p.priority, ...R.stats[i] })),
    summary: {
      avgWaiting: R.avgWaiting, avgTurnaround: R.avgTurnaround, avgResponse: R.avgResponse,
      cpuUtilization: R.cpuUtilization, throughput: R.throughput, makespan: R.makespan,
      busyTime: R.busyTime, idleTime: R.idleTime, switchTime: R.switchTime,
      contextSwitches: R.contextSwitches, preemptions: R.preemptions, maxWaiting: R.maxWaiting,
    },
    computeUs,
    engine: 'js',
  };
  if (full) {
    out.events = R.events;
    out.snapshots = R.snapshots;
  }
  return out;
}

/** Runs every algorithm, like POST /api/compare. */
export function runCompare(procs, cfg) {
  const results = [];
  let best = '', bestWait = Infinity, totalUs = 0;
  for (const algo of ALGO_KEYS) {
    const c = { ...cfg, algo };
    if (validate(procs, c)) continue;
    const r = runResult(procs, c, false);
    totalUs += r.computeUs;
    if (r.summary.avgWaiting < bestWait - 1e-9) {
      bestWait = r.summary.avgWaiting;
      best = algo;
    }
    results.push(r);
  }
  return { results, best, computeUs: totalUs, bestWait };
}
