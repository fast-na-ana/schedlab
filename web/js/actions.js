// User-level actions shared by the shell, pages and command palette.

import {
  state, simulate, saveAsScenario, saveScenario, setDraft, updateDraft, draftFromPreset,
  validateDraft, makeProcess, payload, DEFAULT_CONFIG, emit,
} from './state.js';
import { PRESET } from './data/presets.js';
import { toast, formDialog } from './lib/ui.js';
import { play } from './lib/sound.js';
import { download, pickFile, clone } from './lib/util.js';

export const go = (path) => {
  if (location.hash !== '#' + path) location.hash = '#' + path;
};

export async function runSimulation({ navigate = true } = {}) {
  const v = validateDraft();
  if (!v.ok) {
    toast(v.message, { type: 'error', title: 'Check the process table' });
    go('/simulate');
    return null;
  }
  play('run');
  try {
    const res = await simulate();
    if (navigate) go('/results');
    return res;
  } catch (e) {
    toast(e.message, { type: 'error', title: 'Simulation failed' });
    return null;
  }
}

const scenarioFields = (d) => [
  { name: 'name', label: 'Name', value: d.name, required: true, maxlength: 60, placeholder: 'e.g. Lab 4 — Question 2' },
  { name: 'description', label: 'Description', type: 'textarea', value: d.description, maxlength: 280, placeholder: 'What does this workload demonstrate?' },
];

export async function saveFlow() {
  const v = validateDraft();
  if (!v.ok) {
    toast(v.message, { type: 'error', title: 'Can’t save yet' });
    return;
  }
  try {
    if (state.draft.id) {
      await saveScenario();
      toast(`“${state.draft.name}” is up to date.`, { title: 'Scenario saved' });
      return;
    }
    const r = await formDialog({
      title: 'Save scenario',
      text: 'Keep this workload and its configuration in your library.',
      iconName: 'save',
      fields: scenarioFields(state.draft),
      confirm: 'Save scenario',
    });
    if (!r) return;
    await saveAsScenario(r);
    toast('Find it any time under Saved scenarios.', {
      title: `“${r.name}” saved`,
      action: { label: 'View', fn: () => go('/scenarios') },
    });
  } catch (e) {
    toast(e.message, { type: 'error', title: 'Could not save' });
  }
}

export async function renameFlow() {
  const r = await formDialog({ title: 'Scenario details', iconName: 'edit', fields: scenarioFields(state.draft), confirm: 'Apply' });
  if (!r) return;
  updateDraft((d) => {
    d.name = r.name;
    d.description = r.description;
  });
  play('success');
}

export function loadPreset(key, { navigate = false } = {}) {
  const preset = PRESET[key];
  const before = clone(state.draft);
  setDraft(draftFromPreset(key));
  toast(preset.desc, {
    type: 'info',
    title: `${preset.name} loaded`,
    action: { label: 'Undo', fn: () => setDraft(before) },
  });
  if (navigate) go('/simulate');
}

export function newScenario() {
  const before = clone(state.draft);
  setDraft({
    id: null,
    name: 'Untitled scenario',
    description: '',
    processes: [makeProcess('P1', 0, 5, 2, 0), makeProcess('P2', 1, 3, 1, 1), makeProcess('P3', 2, 4, 3, 2)],
    config: clone({ ...DEFAULT_CONFIG, algorithm: state.draft.config.algorithm }),
    savedKey: null,
  });
  toast('Started a fresh workload with three processes.', { type: 'info', title: 'New scenario', action: { label: 'Undo', fn: () => setDraft(before) } });
  go('/simulate');
}

export function randomWorkload() {
  const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const n = r(4, 7);
  let t = 0;
  const procs = [];
  for (let i = 0; i < n; i++) {
    procs.push(makeProcess(`P${i + 1}`, t, r(1, 10), r(1, 9), i));
    t += r(0, 4);
  }
  updateDraft((d) => {
    d.processes = procs;
    if (!d.id) d.name = 'Random workload';
  });
  play('whoosh');
}

export function exportDraft() {
  const d = state.draft;
  const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workload';
  download(`${slug}.schedlab.json`, JSON.stringify({ name: d.name, description: d.description, ...payload() }, null, 2));
  toast(`${slug}.schedlab.json downloaded`, { title: 'Exported' });
}

export async function importDraft() {
  const text = await pickFile();
  if (text == null) return;
  try {
    const data = JSON.parse(text);
    const list = Array.isArray(data) ? data : data.processes;
    if (!Array.isArray(list) || !list.length) throw new Error('No processes found in the file.');
    const before = clone(state.draft);
    setDraft({
      id: null,
      name: String(data.name || 'Imported workload').slice(0, 60),
      description: String(data.description || '').slice(0, 280),
      processes: list.slice(0, 32).map((p, i) =>
        makeProcess(String(p.id ?? `P${i + 1}`).slice(0, 12), Number(p.arrival ?? 0), Number(p.burst ?? 1), Number(p.priority ?? 0), i)),
      config: { ...clone(DEFAULT_CONFIG), ...(data.config || {}), mlfq: { ...DEFAULT_CONFIG.mlfq, ...(data.config?.mlfq || {}) } },
      savedKey: null,
    });
    toast(`${list.length} processes imported.`, { title: 'Workload imported', action: { label: 'Undo', fn: () => setDraft(before) } });
    go('/simulate');
  } catch (e) {
    toast(e.message.includes('JSON') ? 'That file isn’t valid JSON.' : e.message, { type: 'error', title: 'Import failed' });
  }
}

export function setAlgorithm(key) {
  updateDraft((d) => (d.config.algorithm = key));
  emit('draft:edit');
}
