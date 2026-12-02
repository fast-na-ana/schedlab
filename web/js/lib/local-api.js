// In-browser stand-in for the C++ server, used by the static GitHub Pages build.
// Implements the same endpoints as src/main.cpp: accounts and scenarios live in this
// browser's localStorage, and schedules come from the JavaScript port of the engine.

import { ApiError } from './api.js';
import { local } from './util.js';
import { parseWorkload, runResult, runCompare } from '../engine/scheduler.js';

const KEY = { users: 'sl.static.users', session: 'sl.static.session', scenarios: 'sl.static.scenarios' };
const DEMO_EMAIL = 'demo@schedlab.app';

const fail = (status, message) => {
  throw new ApiError(message, status);
};
const randomHex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const users = () => local.get(KEY.users, []);
const saveUsers = (u) => local.set(KEY.users, u);
const scenarios = () => local.get(KEY.scenarios, []);
const saveScenarios = (s) => local.set(KEY.scenarios, s);
const newStats = () => ({ runs: 0, compares: 0, realRuns: 0, algos: {} });

function publicUser(u) {
  const { salt, hash, ...rest } = u;
  return { ...rest, demo: !!u.demo };
}

function currentUser() {
  const id = local.get(KEY.session, null);
  return id ? users().find((u) => u.id === id) || null : null;
}

function requireUser() {
  const u = currentUser();
  if (!u) fail(401, 'Please sign in to continue.');
  return u;
}

function updateUser(id, fn) {
  const list = users();
  const u = list.find((x) => x.id === id);
  if (u) {
    fn(u);
    saveUsers(list);
  }
  return u;
}

function workloadOrFail(body) {
  const w = parseWorkload(body);
  if (w.error) fail(422, w.error);
  return w;
}

function storedScenario(owner, { name, description }, procs, config, starred = false) {
  const now = Date.now();
  return {
    id: randomHex(8), ownerId: owner, name, description,
    processes: procs.map(({ id, arrival, burst, priority }) => ({ id, arrival, burst, priority })),
    config, starred, createdAt: now, updatedAt: now,
  };
}

function readScenarioBody(body) {
  const name = String(body.name ?? '').trim();
  const description = String(body.description ?? '').trim();
  if (!name || name.length > 60) fail(422, 'Scenario name must be 1–60 characters.');
  if (description.length > 280) fail(422, 'Description must be at most 280 characters.');
  const { procs, cfg } = workloadOrFail(body);
  return { name, description, procs, config: runResult(procs, cfg, false).config };
}

const pub = (sc) => {
  const { ownerId, ...rest } = sc;
  return rest;
};

function seedDemo(owner) {
  const P = (list) => list.map(([id, arrival, burst, priority]) => ({ id, arrival, burst, priority }));
  const cfg = (algorithm, extra = {}) => ({ algorithm, quantum: 2, contextSwitch: 0, priorityOrder: 'low', aging: 0, mlfq: { quanta: [2, 4, 0], boost: 0 }, ...extra });
  let t = Date.now();
  const list = [
    ['Convoy effect', 'One long CPU-bound job arrives first and every short job queues up behind it.', P([['P1', 0, 18, 2], ['P2', 1, 3, 1], ['P3', 2, 2, 3], ['P4', 3, 4, 2], ['P5', 4, 1, 4]]), cfg('FCFS'), true],
    ['Lab exam — Round Robin', 'Classic exam question: five processes, time quantum 2.', P([['P1', 0, 5, 3], ['P2', 1, 3, 1], ['P3', 2, 1, 4], ['P4', 3, 2, 2], ['P5', 4, 3, 5]]), cfg('RR'), false],
    ['Priority starvation', 'A low-priority job keeps getting pushed back by a stream of urgent ones. Try enabling aging.', P([['P1', 0, 8, 7], ['P2', 1, 3, 1], ['P3', 3, 3, 2], ['P4', 5, 3, 1], ['P5', 7, 3, 2], ['P6', 9, 3, 1]]), cfg('PRIORITY_P'), true],
    ['Interactive vs batch', 'Short interactive bursts mixed with long batch jobs — MLFQ keeps the short ones snappy.', P([['B1', 0, 14, 3], ['I1', 1, 2, 1], ['I2', 3, 1, 1], ['B2', 4, 10, 3], ['I3', 6, 2, 1], ['I4', 10, 1, 1]]), cfg('MLFQ'), false],
  ].map(([name, description, procs, config, starred]) => {
    const sc = storedScenario(owner, { name, description }, procs, config, starred);
    sc.createdAt = sc.updatedAt = t;
    t -= 1000 * 60 * 47;
    return sc;
  });
  saveScenarios([...scenarios(), ...list]);
}

export async function localApi(path, { method = 'GET', body } = {}) {
  const route = `${method} ${path.replace(/\/[0-9a-f]{16}$/, '/:id')}`;
  const id = path.split('/').pop();

  switch (route) {
    case 'POST /api/auth/signup': {
      const name = String(body?.name ?? '').trim();
      const email = String(body?.email ?? '').trim().toLowerCase();
      const password = String(body?.password ?? '');
      if (!name || name.length > 40) fail(422, 'Please enter your name (up to 40 characters).');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) fail(422, 'That email address doesn’t look right.');
      if (password.length < 6) fail(422, 'Password must be at least 6 characters.');
      if (users().some((u) => u.email === email)) fail(409, 'An account with this email already exists.');
      const salt = randomHex(16);
      const u = { id: randomHex(8), name, email, salt, hash: await hashPassword(password, salt), createdAt: Date.now(), stats: newStats() };
      saveUsers([...users(), u]);
      local.set(KEY.session, u.id);
      return { user: publicUser(u) };
    }
    case 'POST /api/auth/login': {
      const email = String(body?.email ?? '').trim().toLowerCase();
      const u = users().find((x) => x.email === email && !x.demo);
      const hash = await hashPassword(String(body?.password ?? ''), u?.salt || '0'.repeat(32));
      if (!u || hash !== u.hash) fail(401, 'Incorrect email or password.');
      local.set(KEY.session, u.id);
      return { user: publicUser(u) };
    }
    case 'POST /api/auth/demo': {
      let u = users().find((x) => x.email === DEMO_EMAIL);
      if (!u) {
        u = { id: randomHex(8), name: 'Demo Student', email: DEMO_EMAIL, salt: '', hash: '', demo: true, createdAt: Date.now(), stats: newStats() };
        saveUsers([...users(), u]);
        seedDemo(u.id);
      }
      local.set(KEY.session, u.id);
      return { user: publicUser(u) };
    }
    case 'POST /api/auth/logout':
      local.del(KEY.session);
      return {};
    case 'GET /api/me': {
      const u = currentUser();
      return { user: u ? publicUser(u) : null };
    }
    case 'PATCH /api/me': {
      const u = requireUser();
      const name = String(body?.name ?? '').trim();
      if (!name || name.length > 40) fail(422, 'Please enter a name (up to 40 characters).');
      return { user: publicUser(updateUser(u.id, (x) => (x.name = name))) };
    }
    case 'POST /api/simulate': {
      const u = requireUser();
      const { procs, cfg } = workloadOrFail(body);
      const res = runResult(procs, cfg, true);
      updateUser(u.id, (x) => {
        const s = (x.stats ||= newStats());
        s.runs++;
        s.algos[cfg.algo] = (s.algos[cfg.algo] || 0) + 1;
        s.lastRun = { algorithm: cfg.algo, avgWaiting: res.summary.avgWaiting, avgTurnaround: res.summary.avgTurnaround, processes: procs.length, at: Date.now() };
      });
      return res;
    }
    case 'POST /api/compare': {
      const u = requireUser();
      const { procs, cfg } = workloadOrFail(body);
      const { bestWait, ...res } = runCompare(procs, cfg);
      updateUser(u.id, (x) => {
        const s = (x.stats ||= newStats());
        s.compares++;
        s.lastCompare = { best: res.best, avgWaiting: bestWait, at: Date.now() };
      });
      return res;
    }
    case 'POST /api/real':
      return fail(501, 'Real-process mode needs the native C++ server — fork(), SIGSTOP and getrusage() can’t run inside a browser.');
    case 'GET /api/system':
      return { static: true };
    case 'GET /api/scenarios': {
      const u = requireUser();
      return { scenarios: scenarios().filter((s) => s.ownerId === u.id).sort((a, b) => b.updatedAt - a.updatedAt).map(pub) };
    }
    case 'POST /api/scenarios': {
      const u = requireUser();
      const all = scenarios();
      if (all.filter((s) => s.ownerId === u.id).length >= 200) fail(409, 'You have reached the limit of 200 saved scenarios.');
      const b = readScenarioBody(body);
      const sc = storedScenario(u.id, b, b.procs, b.config, !!body.starred);
      saveScenarios([...all, sc]);
      return { scenario: pub(sc) };
    }
    case 'PUT /api/scenarios/:id': {
      const u = requireUser();
      const all = scenarios();
      const sc = all.find((s) => s.id === id && s.ownerId === u.id);
      if (!sc) fail(404, 'Scenario not found.');
      if ('processes' in body || 'name' in body) {
        const b = readScenarioBody({ name: sc.name, description: sc.description, processes: sc.processes, config: sc.config, ...body });
        Object.assign(sc, { name: b.name, description: b.description, processes: b.procs.map(({ id: pid, arrival, burst, priority }) => ({ id: pid, arrival, burst, priority })), config: b.config, updatedAt: Date.now() });
      }
      if (typeof body.starred === 'boolean') sc.starred = body.starred;
      saveScenarios(all);
      return { scenario: pub(sc) };
    }
    case 'DELETE /api/scenarios/:id': {
      const u = requireUser();
      const all = scenarios();
      if (!all.some((s) => s.id === id && s.ownerId === u.id)) fail(404, 'Scenario not found.');
      saveScenarios(all.filter((s) => !(s.id === id && s.ownerId === u.id)));
      return {};
    }
    default:
      return fail(404, 'Unknown API endpoint');
  }
}
