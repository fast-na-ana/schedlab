// Dashboard: greeting, current workload, stats, algorithm gallery, presets, recent scenarios.

import { icon } from '../lib/icons.js';
import { countUp } from '../lib/ui.js';
import { esc, greeting, plural, relTime, procVars, fmt, on as delegate } from '../lib/util.js';
import { state, refreshUser, loadScenarios, isDirty, openScenario, emit } from '../state.js';
import { ALGOS, ALGO, configSummary } from '../data/algorithms.js';
import { PRESETS } from '../data/presets.js';
import { workloadHTML } from '../components/gantt.js';
import { loadPreset, setAlgorithm, go, newScenario } from '../actions.js';

const miniSched = (a) => {
  const rows = [0, 1, 2, 3].map((p) => `<div>${a.mini.filter((m) => m[2] === p).map(([s, e]) => `<i style="left:${(s / 14) * 100}%;width:${((e - s) / 14) * 100}%;${procVars(p)}"></i>`).join('')}</div>`);
  return `<div class="mini-sched">${rows.join('')}</div>`;
};

export default {
  title: 'Dashboard',
  crumb: 'Overview',
  async mount(root) {
    const u = state.user;
    const d = state.draft;
    const first = esc(u.name.split(/\s+/)[0]);
    const totalBurst = d.processes.reduce((s, p) => s + Number(p.burst || 0), 0);

    root.innerHTML = `
      <section class="card dash-hero">
        <div class="hero-l">
          <div class="greet">${greeting()}, ${first}.<br><span>What should the CPU do next?</span></div>
          <p class="muted" style="max-width:520px">Build a workload, watch each scheduler make its decisions step by step, and compare the results side by side.</p>
          <div class="actions">
            <button class="btn btn-primary" data-act="run">${icon('zap')} Run current workload</button>
            <a class="btn" href="#/simulate">${icon('sliders')} Edit processes</a>
            <a class="btn btn-ghost" href="#/compare">${icon('compare')} Compare all</a>
          </div>
        </div>
        <div class="hero-r">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span class="label" style="font-size:12px;color:var(--text-3);font-weight:500">Current workload</span>
            ${isDirty() ? '<span class="badge badge-warn">Unsaved</span>' : d.id ? `<span class="badge badge-good">${icon('check')} Saved</span>` : ''}
          </div>
          <b style="font-size:16px;letter-spacing:-.01em">${esc(d.name)}</b>
          <div class="draft-meta">
            <span class="badge">${plural(d.processes.length, 'process', 'processes')}</span>
            <span class="badge">${esc(configSummary(d.config))}</span>
            <span class="badge">${totalBurst} units of work</span>
          </div>
          ${workloadHTML(d.processes, { size: 'lg' })}
        </div>
      </section>

      <div class="stats" id="stats">
        ${['Simulations run', 'Comparisons', 'Saved scenarios', 'Real-process runs'].map((l, i) => `
          <div class="stat"><div class="label">${icon(['zap', 'compare', 'folder', 'terminal'][i])}${l}</div><div class="value"><span data-k="${i}">0</span></div><div class="hint" data-h="${i}">&nbsp;</div></div>`).join('')}
      </div>

      <section class="card">
        <div class="card-head">
          <div><h2>Scheduling algorithms</h2><div class="sub">Pick one to run it on your current workload</div></div>
          <a class="btn btn-sm btn-ghost" href="#/compare">Compare all ${icon('arrow-right')}</a>
        </div>
        <div class="card-body">
          <div class="algo-grid">
            ${ALGOS.map((a) => `
              <button class="algo-tile" data-algo="${a.key}">
                <div class="at-top"><span class="at-code">${a.code}</span><span class="badge ${a.preemptive ? 'badge-accent' : ''}">${a.preemptive ? 'Preemptive' : 'Non-preemptive'}</span></div>
                ${miniSched(a)}
                <div><div class="at-name">${a.name}</div><p>${a.tagline}</p></div>
                <span class="at-go">${icon('arrow-right')}</span>
              </button>`).join('')}
          </div>
        </div>
      </section>

      <div class="grid dash-lower" id="lower">
        <section class="card">
          <div class="card-head">
            <div><h2>Classic workloads</h2><div class="sub">Load a ready-made example to explore a specific behaviour</div></div>
            <button class="btn btn-sm btn-ghost" data-act="new">${icon('plus')} Blank</button>
          </div>
          <div class="card-body"><div class="preset-row">
            ${PRESETS.map((p) => `
              <button class="preset-card" data-preset="${p.key}">
                <div style="display:flex;justify-content:space-between;align-items:center">${icon(p.icon)}<span class="badge">${ALGO[p.algorithm].short}</span></div>
                ${workloadHTML(p.processes.map(([id, a, b], i) => ({ id, arrival: a, burst: b, c: i })))}
                <b>${p.name}</b><p>${p.desc}</p>
              </button>`).join('')}
          </div></div>
        </section>
        <section class="card" id="recent">
          <div class="card-head"><div><h2>Recent scenarios</h2><div class="sub">Your saved library</div></div><a class="btn btn-sm btn-ghost" href="#/scenarios">View all ${icon('arrow-right')}</a></div>
          <div class="list">${[0, 1, 2].map(() => '<div class="list-item"><div class="skel" style="height:34px;flex:1"></div></div>').join('')}</div>
        </section>
      </div>`;


    const offs = [
      delegate(root, 'click', '[data-act="new"]', () => newScenario()),
      delegate(root, 'click', '[data-algo]', (_, b) => {
        setAlgorithm(b.dataset.algo);
        go('/results');
      }),
      delegate(root, 'click', '[data-preset]', (_, b) => loadPreset(b.dataset.preset, { navigate: true })),
      delegate(root, 'click', '[data-scn]', (_, b) => {
        const sc = state.scenarios.find((s) => s.id === b.dataset.scn);
        if (sc) {
          openScenario(sc);
          go('/simulate');
        }
      }),
    ];

    const [user, scns] = await Promise.all([refreshUser(), loadScenarios().catch(() => [])]);
    emit('scenarios');
    const s = user?.stats || {};
    const algos = Object.entries(s.algos || {}).sort((a, b) => b[1] - a[1]);
    const values = [s.runs || 0, s.compares || 0, scns.length, s.realRuns || 0];
    values.forEach((v, i) => countUp(root.querySelector(`[data-k="${i}"]`), v, { digits: 0, duration: 1100 }));
    const hints = [
      algos.length ? `Most used: ${ALGO[algos[0][0]]?.short || algos[0][0]}` : 'Run your first simulation',
      s.lastCompare ? `Last winner: ${ALGO[s.lastCompare.best]?.short || s.lastCompare.best} (${fmt(s.lastCompare.avgWaiting)} avg wait)` : 'Compare all 7 at once',
      scns.filter((x) => x.starred).length ? `${scns.filter((x) => x.starred).length} starred` : 'Save from the top bar',
      s.realRuns ? 'fork() + getrusage()' : 'Try it on real processes',
    ];
    hints.forEach((h, i) => (root.querySelector(`[data-h="${i}"]`).textContent = h));

    const recent = root.querySelector('#recent .list');
    if (!scns.length) {
      recent.innerHTML = `<div class="empty" style="padding:28px 20px">
        <p>No saved scenarios yet. Save your current workload to build a library.</p>
        <div class="actions"><button class="btn btn-sm" data-act="save">${icon('save')} Save current</button></div></div>`;
    } else {
      recent.innerHTML = scns.slice(0, 4).map((sc) => `
        <button class="list-item" data-scn="${sc.id}">
          ${sc.starred ? `<span style="color:#eda100">${icon('star')}</span>` : `<span class="faint">${icon('folder')}</span>`}
          <div class="li-main"><b>${esc(sc.name)}</b><span>${plural(sc.processes.length, 'process', 'processes')} · ${esc(ALGO[sc.config.algorithm]?.short || '')} · ${relTime(sc.updatedAt)}</span></div>
          ${workloadHTML(sc.processes.map((p, i) => ({ ...p, c: i })))}
        </button>`).join('');
    }
    return () => offs.forEach((f) => f());
  },
};
