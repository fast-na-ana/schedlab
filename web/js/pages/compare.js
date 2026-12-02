// Compare: every algorithm on the same workload — winner, ranked bars, metric table, stacked Gantts.

import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { segHTML, wireSegs, showTip, hideTip } from '../lib/ui.js';
import { $, esc, fmt, procVars, local, reducedMotion } from '../lib/util.js';
import { state, ensureCompare, on, setDraft, updateDraft, emit } from '../state.js';
import { ALGO, configSummary } from '../data/algorithms.js';
import { Gantt, ganttData, legendHTML } from '../components/gantt.js';
import { go } from '../actions.js';

const METRICS = [
  { key: 'avgWaiting', label: 'Avg waiting', lower: true, digits: 2 },
  { key: 'avgTurnaround', label: 'Avg turnaround', lower: true, digits: 2 },
  { key: 'avgResponse', label: 'Avg response', lower: true, digits: 2 },
  { key: 'maxWaiting', label: 'Max waiting', lower: true, digits: 0 },
  { key: 'contextSwitches', label: 'Switches', lower: true, digits: 0 },
];
const TABLE_COLS = [
  ...METRICS,
  { key: 'cpuUtilization', label: 'Utilization', lower: false, digits: 1, suffix: '%' },
  { key: 'throughput', label: 'Throughput', lower: false, digits: 3 },
  { key: 'makespan', label: 'Makespan', lower: true, digits: 0 },
];

export default {
  title: 'Compare algorithms',
  crumb: 'Simulate',
  workload: true,
  async mount(root, { isCurrent }) {
    root.innerHTML = `<section class="card card-pad"><div class="skel" style="height:56px"></div></section>
      <section class="card card-pad">${[0, 1, 2, 3, 4, 5, 6].map(() => '<div class="skel" style="height:22px;margin:8px 0"></div>').join('')}</section>`;
    let cmp;
    try {
      cmp = await ensureCompare();
    } catch (e) {
      root.innerHTML = `<section class="card empty">${icon('alert', 'empty-art')}<h2>Couldn’t compare</h2><p>${esc(e.message)}</p><div class="actions"><a class="btn btn-primary" href="#/simulate">Fix the workload</a></div></section>`;
      return;
    }
    if (!isCurrent()) return;

    let metric = local.get('sl.metric', 'avgWaiting');
    const gantts = [];

    const render = () => {
      const R = cmp.results;
      const best = Math.min(...R.map((r) => r.summary.avgWaiting));
      const winners = R.filter((r) => Math.abs(r.summary.avgWaiting - best) < 1e-9);
      const worst = R.reduce((a, b) => (b.summary.avgWaiting > a.summary.avgWaiting ? b : a));
      const gain = worst.summary.avgWaiting > 0 ? (1 - best / worst.summary.avgWaiting) * 100 : 0;
      const names = winners.map((w) => ALGO[w.algorithm].short);
      const nameList = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];

      root.innerHTML = `
        <section class="card winner">
          <div class="confetti"></div>
          <div class="trophy">${icon('trophy')}</div>
          <div>
            <h2>${esc(nameList)} ${winners.length > 1 ? 'tie' : 'wins'} on this workload</h2>
            <p>Lowest average waiting time: <b class="mono">${fmt(best)}</b>${worst.algorithm !== winners[0].algorithm ? ` — ${fmt(gain, 0)}% less than ${ALGO[worst.algorithm].short} (${fmt(worst.summary.avgWaiting)})` : ''}. All ${R.length} schedules computed in ${fmt(cmp.computeUs, 0)} µs.</p>
          </div>
          <button class="btn" data-open="${winners[0].algorithm}">${icon('play')} Open ${esc(ALGO[winners[0].algorithm].short)}</button>
        </section>

        <section class="card">
          <div class="card-head">
            <div><h2>Head to head</h2><div class="sub">${esc(configSummary({ ...state.draft.config, algorithm: 'RR' }))} · MLFQ ${state.draft.config.mlfq.quanta.map((q) => q || 'FCFS').join('/')} · lower is better</div></div>
            <div class="actions">${segHTML(METRICS.map((m) => ({ value: m.key, label: m.label })), metric, { name: 'metric' })}</div>
          </div>
          <div class="card-body"><div class="bars" id="bars"></div></div>
        </section>

        <section class="card">
          <div class="card-head"><div><h2>Every metric</h2><div class="sub">Best value in each column is highlighted</div></div></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Algorithm</th>${TABLE_COLS.map((c) => `<th class="num">${c.label}</th>`).join('')}</tr></thead>
            <tbody>${R.map((r) => `<tr data-open="${r.algorithm}" style="cursor:pointer">
              <td><b>${esc(ALGO[r.algorithm].short)}</b> <span class="faint" style="font-size:12px">${ALGO[r.algorithm].preemptive ? 'preemptive' : ''}</span></td>
              ${TABLE_COLS.map((c) => {
                const vals = R.map((x) => x.summary[c.key]);
                const bestV = c.lower ? Math.min(...vals) : Math.max(...vals);
                const allSame = vals.every((x) => Math.abs(x - vals[0]) < 1e-9);
                const v = r.summary[c.key];
                return `<td class="num ${!allSame && Math.abs(v - bestV) < 1e-9 ? 'best-cell' : ''}">${fmt(v, c.digits)}${c.suffix || ''}</td>`;
              }).join('')}</tr>`).join('')}</tbody>
          </table></div>
        </section>

        <section class="card">
          <div class="card-head"><div><h2>Schedules side by side</h2><div class="sub">Same workload, same time axis — click a row to open it</div></div>${legendHTML(state.draft.processes, state.draft.processes.map((p) => p.c))}</div>
          <div class="card-body"><div class="stack-gantts" id="stack"></div></div>
        </section>`;
      [...root.children].forEach((c, i) => c.style.setProperty('--i', i));

      // confetti
      if (!reducedMotion()) {
        const conf = root.querySelector('.confetti');
        conf.innerHTML = Array.from({ length: 22 }, (_, i) => `<i style="left:${4 + Math.random() * 92}%;${procVars(i % 8)};animation-delay:${200 + Math.random() * 500}ms;transform:rotate(${Math.random() * 180}deg)"></i>`).join('');
      }

      renderBars(false);
      wireSegs(root, (name, value) => {
        if (name === 'metric') {
          metric = value;
          local.set('sl.metric', metric);
          renderBars(true);
        }
      });

      // stacked gantts with a shared end time
      gantts.forEach((g) => g.destroy());
      gantts.length = 0;
      const end = Math.max(...R.map((r) => r.summary.makespan));
      const stack = $('#stack', root);
      stack.innerHTML = R.map((r, i) => `<div class="sg-row" data-open="${r.algorithm}"><div class="sg-name">${esc(ALGO[r.algorithm].short)}<small>wait ${fmt(r.summary.avgWaiting)}</small></div><div data-g="${i}"></div></div>`).join('');
      R.forEach((r, i) => {
        const data = { ...ganttData(r), end };
        gantts.push(new Gantt(stack.querySelector(`[data-g="${i}"]`), data, { compact: true, axis: i === R.length - 1 ? 'nice' : false, minUnitPx: 0, animate: true }));
      });
    };

    const renderBars = (animateFromCurrent) => {
      const m = METRICS.find((x) => x.key === metric);
      const R = [...cmp.results].sort((a, b) => (a.summary[metric] - b.summary[metric]) * (m.lower ? 1 : -1) || a.summary.avgWaiting - b.summary.avgWaiting);
      const vals = R.map((r) => r.summary[metric]);
      const max = Math.max(...vals, 1e-9);
      const bestV = m.lower ? Math.min(...vals) : Math.max(...vals);
      const bars = $('#bars', root);
      const prev = new Map([...bars.querySelectorAll('.bar-row')].map((b) => [b.dataset.open, b.getBoundingClientRect().top]));
      bars.innerHTML = R.map((r, i) => {
        const v = r.summary[metric];
        return `<div class="bar-row ${Math.abs(v - bestV) < 1e-9 ? 'best' : ''}" data-open="${r.algorithm}" data-v="${v}">
          <div class="bar-name"><span class="rank">${i + 1}</span>${esc(ALGO[r.algorithm].short)}</div>
          <div class="bar-track"><div class="bar-fill" data-w="${(v / max) * 100}"></div><span class="bar-val">${fmt(v, m.digits)}</span></div>
        </div>`;
      }).join('');
      // FLIP the rows into their new rank order
      bars.querySelectorAll('.bar-row').forEach((b) => {
        const before = prev.get(b.dataset.open);
        if (animateFromCurrent && before != null && !reducedMotion()) {
          const dy = before - b.getBoundingClientRect().top;
          if (dy) b.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 500, easing: 'cubic-bezier(.16,1,.3,1)' });
        }
      });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        bars.querySelectorAll('.bar-fill').forEach((f, i) => {
          f.style.transitionDelay = animateFromCurrent ? '0ms' : `${i * 60}ms`;
          f.style.width = `calc((100% - 58px) * ${Number(f.dataset.w) / 100})`;
        });
      }));
    };

    render();
    play('success');

    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-open]');
      if (!t) return;
      updateDraft((d) => (d.config.algorithm = t.dataset.open), { silent: true });
      emit('draft:edit');
      go('/results');
    });
    root.addEventListener('mouseover', (e) => {
      const b = e.target.closest('.bar-row');
      if (!b) return;
      const r = cmp.results.find((x) => x.algorithm === b.dataset.open);
      const rect = b.querySelector('.bar-fill').getBoundingClientRect();
      showTip(`<b>${esc(ALGO[r.algorithm].name)}</b>${METRICS.map((m) => `<div class="tt-row"><span>${m.label}</span><span>${fmt(r.summary[m.key], m.digits)}</span></div>`).join('')}`, rect.right, rect.top);
    });
    root.addEventListener('mouseout', (e) => {
      const b = e.target.closest('.bar-row');
      if (b && !b.contains(e.relatedTarget)) hideTip();
    });

    const off = on('draft', async () => {
      try {
        cmp = await ensureCompare();
        if (isCurrent()) render();
      } catch { /* keep last */ }
    });
    return () => {
      off();
      gantts.forEach((g) => g.destroy());
    };
  },
};
