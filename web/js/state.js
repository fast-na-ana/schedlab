// Application state: the signed-in user, the working draft (processes + config),
// cached simulation results and saved scenarios.

import { api } from './lib/api.js';
import { local, clone, uid } from './lib/util.js';
import { PRESET } from './data/presets.js';

const listeners = {};
export function on(evt, fn) {
  (listeners[evt] ||= new Set()).add(fn);
  return () => listeners[evt].delete(fn);
}
export function emit(evt, data) {
  listeners[evt]?.forEach((fn) => fn(data));
}

export const DEFAULT_CONFIG = {
  algorithm: 'SRTF',
  quantum: 2,
  contextSwitch: 0,
  priorityOrder: 'low',
  aging: 0,
  mlfq: { quanta: [2, 4, 0], boost: 0 },
};

export const LIMITS = { processes: 32, arrival: [0, 1000], burst: [1, 200], priority: [0, 99] };

export const state = {
  user: null,
  draft: null,
  result: null,
  resultKey: '',
  prevResult: null,
  compare: null,
  compareKey: '',
  real: null,
  realOpts: local.get('sl.real', { mode: 'enforce', unitMs: 20 }),
  scenarios: null,
};

/* ───────────── processes & drafts ───────────── */

export const makeProcess = (id, arrival, burst, priority, c) => ({ key: uid(), id, arrival, burst, priority, c });

export function nextColor(procs) {
  const used = new Set(procs.map((p) => p.c));
  for (let i = 0; i < 16; i++) if (!used.has(i)) return i;
  return procs.length % 16;
}

export function nextId(procs) {
  const ids = new Set(procs.map((p) => p.id));
  let n = procs.length + 1;
  while (ids.has('P' + n)) n++;
  return 'P' + n;
}

function normalizeConfig(cfg = {}) {
  const c = { ...clone(DEFAULT_CONFIG), ...clone(cfg) };
  c.mlfq = { ...clone(DEFAULT_CONFIG.mlfq), ...(cfg.mlfq || {}) };
  return c;
}

export function draftFromPreset(key) {
  const p = PRESET[key] || PRESET.classic;
  const config = normalizeConfig({ algorithm: p.algorithm, ...(p.quantum ? { quantum: p.quantum } : {}) });
  return {
    id: null,
    name: p.name,
    description: p.desc,
    processes: p.processes.map(([id, a, b, pr], i) => makeProcess(id, a, b, pr, i)),
    config,
    savedKey: null,
  };
}

export function draftFromScenario(sc) {
  const d = {
    id: sc.id,
    name: sc.name,
    description: sc.description || '',
    processes: sc.processes.map((p, i) => makeProcess(p.id, p.arrival, p.burst, p.priority, i)),
    config: normalizeConfig(sc.config),
    savedKey: null,
  };
  d.savedKey = contentKey(d);
  return d;
}

const draftStorageKey = () => `sl.draft.${state.user?.id || 'anon'}`;

export function loadDraft() {
  const d = local.get(draftStorageKey(), null);
  if (d && Array.isArray(d.processes) && d.config) {
    d.config = normalizeConfig(d.config);
    d.processes.forEach((p, i) => {
      p.key ||= uid();
      if (p.c == null) p.c = i;
    });
    state.draft = d;
  } else {
    state.draft = draftFromPreset('classic');
  }
  state.result = state.compare = state.prevResult = state.real = null;
  state.scenarios = null;
}

const persist = () => local.set(draftStorageKey(), state.draft);

export function setDraft(d) {
  state.draft = d;
  state.result = state.compare = state.prevResult = state.real = null;
  persist();
  emit('draft');
}

export function updateDraft(fn, { silent = false } = {}) {
  fn(state.draft);
  persist();
  if (!silent) emit('draft');
}

export function payload(d = state.draft, algorithm) {
  return {
    processes: d.processes.map((p) => ({
      id: String(p.id).trim(),
      arrival: Number(p.arrival),
      burst: Number(p.burst),
      priority: Number(p.priority),
    })),
    config: { ...clone(d.config), ...(algorithm ? { algorithm } : {}) },
  };
}

export const workloadKey = (d = state.draft, algorithm) => JSON.stringify(payload(d, algorithm));
export const contentKey = (d = state.draft) => JSON.stringify({ n: d.name, ds: d.description, w: payload(d) });
export const isDirty = () => state.draft.savedKey !== contentKey();

/** Client-side validation mirroring the C++ engine. Returns {ok, errors: {key: {field: msg}}, message}. */
export function validateDraft(d = state.draft) {
  const errors = {};
  let message = '';
  const set = (p, field, msg) => {
    (errors[p.key] ||= {})[field] = msg;
    message ||= msg;
  };
  const isInt = (v) => v !== '' && Number.isInteger(Number(v));
  const seen = new Map();
  if (!d.processes.length) message = 'Add at least one process.';
  for (const p of d.processes) {
    const id = String(p.id).trim();
    if (!id) set(p, 'id', 'Every process needs a name.');
    else if (id.length > 12) set(p, 'id', `${id}: name is longer than 12 characters.`);
    else if (seen.has(id)) {
      set(p, 'id', `${id} is used more than once.`);
      set(seen.get(id), 'id', `${id} is used more than once.`);
    }
    seen.set(id, p);
    if (!isInt(p.arrival) || p.arrival < 0 || p.arrival > 1000) set(p, 'arrival', `${id || 'Process'}: arrival must be a whole number 0–1000.`);
    if (!isInt(p.burst) || p.burst < 1 || p.burst > 200) set(p, 'burst', `${id || 'Process'}: burst must be a whole number 1–200.`);
    if (!isInt(p.priority) || p.priority < 0 || p.priority > 99) set(p, 'priority', `${id || 'Process'}: priority must be a whole number 0–99.`);
  }
  return { ok: !message, errors, message };
}

/* ───────────── simulation ───────────── */

function decorate(res) {
  res.colors = state.draft.processes.map((p) => p.c);
  return res;
}

let inflight = null;
let inflightKey = '';

/** Runs the current draft through the C++ engine. Concurrent calls for the same input share one request. */
export function simulate(algorithm) {
  if (algorithm && algorithm !== state.draft.config.algorithm) {
    updateDraft((d) => (d.config.algorithm = algorithm), { silent: true });
  }
  const body = payload();
  const key = JSON.stringify(body);
  if (inflight && inflightKey === key) return inflight;
  inflightKey = key;
  const p = (async () => {
    const res = decorate(await api('/api/simulate', { method: 'POST', body }));
    if (state.result && state.result.algorithm !== res.algorithm) state.prevResult = state.result;
    state.result = res;
    state.resultKey = key;
    emit('result', res);
    return res;
  })().finally(() => {
    if (inflight === p) inflight = null;
  });
  inflight = p;
  if (algorithm) emit('draft:edit');
  return p;
}

export async function ensureResult() {
  if (state.result && state.resultKey === workloadKey()) return state.result;
  return simulate();
}

const compareKeyOf = () => JSON.stringify({ ...payload(), config: { ...state.draft.config, algorithm: '*' } });

export async function ensureCompare(force = false) {
  const key = compareKeyOf();
  if (!force && state.compare && state.compareKey === key) return state.compare;
  const res = await api('/api/compare', { method: 'POST', body: payload() });
  res.results.forEach(decorate);
  state.compare = res;
  state.compareKey = key;
  return res;
}

export async function runReal() {
  local.set('sl.real', state.realOpts);
  const body = { ...payload(), unitMs: state.realOpts.unitMs, mode: state.realOpts.mode };
  const res = await api('/api/real', { method: 'POST', body });
  res.colors = state.draft.processes.map((p) => p.c);
  state.real = res;
  return res;
}

export const resultIsStale = () => !state.result || state.resultKey !== workloadKey();

/* ───────────── scenarios ───────────── */

export async function loadScenarios(force = false) {
  if (!state.scenarios || force) {
    const r = await api('/api/scenarios');
    state.scenarios = r.scenarios;
  }
  return state.scenarios;
}

function scenarioBody(d = state.draft) {
  return { name: d.name, description: d.description, ...payload(d) };
}

export async function saveAsScenario({ name, description }) {
  updateDraft((d) => {
    d.name = name;
    d.description = description;
  }, { silent: true });
  const r = await api('/api/scenarios', { method: 'POST', body: scenarioBody() });
  updateDraft((d) => {
    d.id = r.scenario.id;
    d.savedKey = contentKey(d);
  });
  if (state.scenarios) state.scenarios.unshift(r.scenario);
  emit('scenarios');
  return r.scenario;
}

export async function saveScenario() {
  const r = await api(`/api/scenarios/${state.draft.id}`, { method: 'PUT', body: scenarioBody() });
  updateDraft((d) => (d.savedKey = contentKey(d)));
  if (state.scenarios) {
    const i = state.scenarios.findIndex((s) => s.id === r.scenario.id);
    if (i >= 0) state.scenarios.splice(i, 1);
    state.scenarios.unshift(r.scenario);
  }
  return r.scenario;
}

export async function createScenario(sc) {
  const r = await api('/api/scenarios', { method: 'POST', body: sc });
  if (state.scenarios) state.scenarios.unshift(r.scenario);
  emit('scenarios');
  return r.scenario;
}

export async function patchScenario(id, patch) {
  const r = await api(`/api/scenarios/${id}`, { method: 'PUT', body: patch });
  if (state.scenarios) {
    const i = state.scenarios.findIndex((s) => s.id === id);
    if (i >= 0) state.scenarios[i] = r.scenario;
  }
  if (state.draft.id === id && (patch.name || patch.description !== undefined)) {
    updateDraft((d) => {
      d.name = r.scenario.name;
      d.description = r.scenario.description;
      if (d.savedKey) d.savedKey = contentKey(d);
    });
  }
  return r.scenario;
}

export async function deleteScenario(id) {
  await api(`/api/scenarios/${id}`, { method: 'DELETE' });
  if (state.scenarios) state.scenarios = state.scenarios.filter((s) => s.id !== id);
  emit('scenarios');
  if (state.draft.id === id) updateDraft((d) => {
    d.id = null;
    d.savedKey = null;
  });
}

export function openScenario(sc) {
  setDraft(draftFromScenario(sc));
}

export async function refreshUser() {
  try {
    const r = await api('/api/me');
    if (r.user) {
      state.user = r.user;
      emit('user');
    }
  } catch { /* ignore */ }
  return state.user;
}
