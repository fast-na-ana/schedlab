// Differential test: the JavaScript port (web/js/engine/scheduler.js, used by the static
// GitHub Pages build) must produce exactly the same schedules as the C++ engine.
//
//   ./build/schedlab --port 8099 --data /tmp/schedlab-test &
//   node tests/compare_engines.mjs http://127.0.0.1:8099 [cases]

import { parseWorkload, runResult } from '../web/js/engine/scheduler.js';

const base = process.argv[2] || 'http://127.0.0.1:8099';
const cases = Number(process.argv[3] || 600);
const ALGOS = ['FCFS', 'SJF', 'SRTF', 'PRIORITY', 'PRIORITY_P', 'RR', 'MLFQ'];

const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];

async function login() {
  const res = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Engine test', email: `engine-${Date.now()}@schedlab.test`, password: Math.random().toString(36) + 'Aa1!' }),
  });
  if (!res.ok) throw new Error(`signup failed: ${res.status}`);
  return res.headers.get('set-cookie').split(';')[0];
}

function randomBody() {
  const n = r(1, 9);
  const processes = Array.from({ length: n }, (_, i) => ({ id: `P${i + 1}`, arrival: r(0, 14), burst: r(1, 12), priority: r(0, 9) }));
  const levels = r(2, 4);
  const quanta = Array.from({ length: levels }, (_, i) => (i === levels - 1 && Math.random() < 0.6 ? 0 : r(1, 6)));
  return {
    processes,
    config: {
      algorithm: pick(ALGOS),
      quantum: r(1, 5),
      contextSwitch: pick([0, 0, 0, 1, 2]),
      priorityOrder: pick(['low', 'high']),
      aging: pick([0, 0, 1, 2, 4]),
      mlfq: { quanta, boost: pick([0, 0, 5, 9]) },
    },
  };
}

function diff(a, b, path = '') {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6 ? null : `${path}: ${a} != ${b}`;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return `${path}: length ${a?.length} != ${b?.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = diff(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (k === 'computeUs' || k === 'engine') continue;
      const d = diff(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}

const cookie = await login();
let failures = 0;
const perAlgo = {};
for (let c = 0; c < cases; c++) {
  const body = randomBody();
  const res = await fetch(`${base}/api/simulate`, { method: 'POST', headers: { cookie }, body: JSON.stringify(body) });
  const cpp = await res.json();
  const parsed = parseWorkload(body);
  if (!res.ok || parsed.error) {
    if (!res.ok !== !!parsed.error) {
      failures++;
      console.log('validation mismatch', cpp.error, parsed.error);
    }
    continue;
  }
  const js = runResult(parsed.procs, parsed.cfg, true);
  const d = diff(cpp, js);
  perAlgo[body.config.algorithm] = (perAlgo[body.config.algorithm] || 0) + 1;
  if (d) {
    failures++;
    if (failures <= 5) console.log(`✗ mismatch ${d}\n  input: ${JSON.stringify(body)}`);
  }
}
console.log(`compared ${cases} random workloads`, perAlgo);
console.log(failures ? `✗ ${failures} mismatches` : '✓ JavaScript and C++ engines agree exactly');
process.exit(failures ? 1 : 0);
