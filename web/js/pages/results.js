// Results: KPI tiles, static Gantt chart, per-process table with formulas, insights.

import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { countUp, segHTML, wireSegs, setSeg, menu, toast } from '../lib/ui.js';
import { $, esc, fmt, procVars, texClass, download, local } from '../lib/util.js';
import { state, simulate, ensureResult, on, resultIsStale } from '../state.js';
import { ALGOS, ALGO, isPriority, configSummary } from '../data/algorithms.js';
import { Gantt, ganttData, legendHTML } from '../components/gantt.js';

const KPIS = [
  { key: 'avgWaiting', label: 'Avg waiting time', icon: 'hourglass', lower: true, digits: 2 },
  { key: 'avgTurnaround', label: 'Avg turnaround', icon: 'restart', lower: true, digits: 2 },
  { key: 'avgResponse', label: 'Avg response time', icon: 'zap', lower: true, digits: 2 },
  { key: 'cpuUtilization', label: 'CPU utilization', icon: 'gauge', lower: false, digits: 1, suffix: '%' },
  { key: 'throughput', label: 'Throughput', icon: 'activity', lower: false, digits: 3, unit: 'proc / unit' },
  { key: 'contextSwitches', label: 'Context switches', icon: 'swap', lower: true, digits: 0 },
];

export function loadingHTML() {
  return `<div class="stats">${KPIS.map(() => '<div class="stat"><div class="skel" style="height:14px;width:60%"></div><div class="skel" style="height:28px;width:45%;margin-top:6px"></div></div>').join('')}</div>
    <section class="card card-pad"><div class="skel" style="height:18px;width:30%;margin-bottom:18px"></div><div class="skel" style="height:56px"></div></section>`;
}

export function errorHTML(e) {
  return `<section class="card empty">${icon('alert', 'empty-art')}<h2>Couldn’t run the simulation</h2><p>${esc(e.message)}</p><div class="actions"><a class="btn btn-primary" href="#/simulate">${icon('sliders')} Fix the workload</a></div></section>`;
}

function insights(res) {
  const s = res.summary;
  const P = res.processes;
  const pill = (i) => `<span class="pill"><i class="dot ${texClass(res.colors[i])}" style="${procVars(res.colors[i])}"></i>${esc(P[i].id)}</span>`;
  const out = [];
  out.push({ icon: 'info', html: ALGO[res.algorithm].insight });
  const maxW = P.reduce((m, p, i) => (p.waiting > P[m].waiting ? i : m), 0);
  const minR = P.reduce((m, p, i) => (p.response < P[m].response ? i : m), 0);
  out.push({ icon: 'hourglass', html: `${pill(maxW)} waited the longest — <b>${P[maxW].waiting}</b> units, against an average of <b>${fmt(s.avgWaiting)}</b>.` });
  if (s.idleTime > 0) {
    const gaps = res.slices.filter((x) => x.p === -1).map((x) => `${x.s}–${x.e}`).slice(0, 3).join(', ');
    out.push({ icon: 'idle', html: `The CPU sat idle for <b>${s.idleTime}</b> ${s.idleTime === 1 ? 'unit' : 'units'} (t = ${gaps}) because nothing was ready, so utilization is <b>${fmt(s.cpuUtilization, 1)}%</b>.` });
  } else {
    out.push({ icon: 'gauge', html: `The CPU was never idle — <b>${fmt(s.cpuUtilization, 1)}%</b> utilization over <b>${s.makespan}</b> time units.` });
  }
  out.push({
    icon: 'swap',
    html: `<b>${s.contextSwitches}</b> context ${s.contextSwitches === 1 ? 'switch' : 'switches'} and <b>${s.preemptions}</b> ${s.preemptions === 1 ? 'preemption' : 'preemptions'}${s.switchTime ? `, costing <b>${s.switchTime}</b> units of switching overhead` : ''}.`,
  });
  out.push({ icon: 'zap', html: `${pill(minR)} got the CPU fastest after arriving (response <b>${P[minR].response}</b>).` });
  const cmp = state.compare;
  if (cmp && cmp.results.length) {
    const best = cmp.results.find((r) => r.algorithm === cmp.best);
    if (best && best.algorithm !== res.algorithm) {
      out.push({ icon: 'trophy', html: `On this workload <b>${ALGO[best.algorithm].name}</b> achieves the lowest average wait (<b>${fmt(best.summary.avgWaiting)}</b>). <a href="#/compare">See the comparison →</a>` });
    } else if (best) {
      out.push({ icon: 'trophy', html: `This is the <b>best</b> algorithm for this workload by average waiting time.` });
    }
  }
  return out.map((i) => `<div class="insight"><span class="ii">${icon(i.icon)}</span><div>${i.html}</div></div>`).join('');
}

export default {
  title: 'Results',
  crumb: 'Simulate',
  workload: true,
  async mount(root, { isCurrent }) {
    root.innerHTML = loadingHTML();
    let res;
    try {
      res = await ensureResult();
    } catch (e) {
      root.innerHTML = errorHTML(e);
      return;
    }
    if (!isCurrent()) return;

    let view = local.get('sl.view', 'timeline');
    let showWork = local.get('sl.work', false);
    let sort = { key: null, dir: 1 };
    let gantt = null;

    root.innerHTML = `
      <div class="results-head">
        <div class="algo-tabs">${segHTML(ALGOS.map((a) => ({ value: a.key, label: a.short })), res.algorithm, { name: 'algo' })}</div>
        <div class="info">
          <a class="btn" href="#/gantt">${icon('play')} Watch playback</a>
          <button class="btn btn-icon" data-act="export" data-tip="Export results" aria-label="Export results">${icon('download')}</button>
        </div>
      </div>
      <div class="stats" id="kpis">
        ${KPIS.map((k) => `<div class="stat"><div class="label">${icon(k.icon)}${k.label}</div><div class="value"><span data-kpi="${k.key}">0</span>${k.unit ? `<small>${k.unit}</small>` : ''}</div><div class="delta flat" data-delta="${k.key}">&nbsp;</div></div>`).join('')}
      </div>
      <section class="card gantt-card">
        <div class="card-head">
          <div><h2>Gantt chart</h2><div class="sub" id="g-sub"></div></div>
          <div class="actions" id="view-seg"></div>
        </div>
        <div class="card-body">
          <div id="gantt"></div>
          <div class="gantt-foot"><div id="legend"></div><span class="engine-note" id="engine"></span></div>
        </div>
      </section>
      <div class="grid results-lower" id="lower">
        <section class="card">
          <div class="card-head">
            <div><h2>Per-process results</h2><div class="sub">Hover a row to find it in the chart</div></div>
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-2);cursor:pointer">Show working <span class="switch"><input type="checkbox" id="work" ${showWork ? 'checked' : ''}><i></i></span></label>
          </div>
          <div class="table-wrap" id="table"></div>
        </section>
        <section class="card">
          <div class="card-head"><div><h2>Insights</h2><div class="sub">What happened in this schedule</div></div></div>
          <div class="insights" id="insights"></div>
        </section>
      </div>`;

    const renderViewSeg = () => {
      const opts = [{ value: 'timeline', label: 'CPU', icon: 'cpu' }, { value: 'lanes', label: 'Per process', icon: 'gantt' }];
      if (res.algorithm === 'MLFQ') opts.push({ value: 'queues', label: 'Queues', icon: 'layers' });
      if (view === 'queues' && res.algorithm !== 'MLFQ') view = 'timeline';
      $('#view-seg', root).innerHTML = segHTML(opts, view, { name: 'view' });
      wireSegs($('#view-seg', root), onSeg);
    };

    const renderKpis = () => {
      const prev = state.prevResult && state.prevResult.algorithm !== res.algorithm && state.prevResult.processes.length === res.processes.length ? state.prevResult : null;
      for (const k of KPIS) {
        countUp(root.querySelector(`[data-kpi="${k.key}"]`), res.summary[k.key], { digits: k.digits, suffix: k.suffix || '' });
        const el = root.querySelector(`[data-delta="${k.key}"]`);
        if (!prev) {
          el.className = 'delta flat';
          el.innerHTML = k.key === 'avgWaiting' ? `max ${res.summary.maxWaiting}` : k.key === 'cpuUtilization' ? `${res.summary.busyTime} busy · ${res.summary.idleTime} idle` : k.key === 'contextSwitches' ? `${res.summary.preemptions} preemptions` : k.key === 'avgTurnaround' ? `makespan ${res.summary.makespan}` : '&nbsp;';
          continue;
        }
        const d = res.summary[k.key] - prev.summary[k.key];
        const good = k.lower ? d < 0 : d > 0;
        const tiny = Math.abs(d) < 1e-9;
        el.className = `delta ${tiny ? 'flat' : good ? 'good' : 'bad'}`;
        el.innerHTML = tiny ? `same as ${ALGO[prev.algorithm].short}` : `${icon(d < 0 ? 'arrow-down' : 'arrow-up')}${fmt(Math.abs(d), k.digits)}${k.suffix || ''} vs ${ALGO[prev.algorithm].short}`;
      }
    };

    const columns = () => [
      { key: 'id', label: 'Process' },
      { key: 'arrival', label: 'Arrival', num: true },
      { key: 'burst', label: 'Burst', num: true },
      ...(isPriority(res.algorithm) ? [{ key: 'priority', label: 'Priority', num: true }] : []),
      { key: 'firstRun', label: 'Start', num: true },
      { key: 'completion', label: 'Completion', num: true },
      { key: 'turnaround', label: 'Turnaround', num: true, f: (p) => `${p.completion} − ${p.arrival}` },
      { key: 'waiting', label: 'Waiting', num: true, f: (p) => `${p.turnaround} − ${p.burst}` },
      { key: 'response', label: 'Response', num: true, f: (p) => `${p.firstRun} − ${p.arrival}` },
    ];

    const renderTable = () => {
      const cols = columns();
      const rows = res.processes.map((p, i) => ({ ...p, i }));
      if (sort.key) rows.sort((a, b) => (a[sort.key] > b[sort.key] ? 1 : a[sort.key] < b[sort.key] ? -1 : 0) * sort.dir);
      const s = res.summary;
      $('#table', root).innerHTML = `<table class="table">
        <thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''} sortable ${sort.key === c.key ? 'sorted' : ''} ${sort.key === c.key && sort.dir < 0 ? 'desc' : ''}" data-sort="${c.key}">${c.label}<span class="sort">${icon('chev-down')}</span></th>`).join('')}</tr></thead>
        <tbody>${rows.map((p) => `<tr data-p="${p.i}">${cols.map((c) => {
          if (c.key === 'id') return `<td><span class="pill"><i class="dot ${texClass(res.colors[p.i])}" style="${procVars(res.colors[p.i])}"></i>${esc(p.id)}</span></td>`;
          return `<td class="num">${p[c.key]}${showWork && c.f ? `<span class="formula">${c.f(p)}</span>` : ''}</td>`;
        }).join('')}</tr>`).join('')}</tbody>
        <tfoot><tr>${cols.map((c, ci) => {
          if (ci === 0) return '<td>Average</td>';
          const map = { turnaround: s.avgTurnaround, waiting: s.avgWaiting, response: s.avgResponse };
          return `<td class="num">${map[c.key] != null ? fmt(map[c.key]) : ''}</td>`;
        }).join('')}</tr></tfoot>
      </table>`;
    };

    const highlight = (p) => {
      gantt?.highlight(p);
      root.querySelectorAll('#table tbody tr').forEach((tr) => tr.classList.toggle('dim', p != null && Number(tr.dataset.p) !== p));
      const lg = root.querySelector('#legend .legend');
      lg?.classList.toggle('has-hl', p != null);
      lg?.querySelectorAll('.legend-item').forEach((l) => l.classList.toggle('hl', Number(l.dataset.p) === p));
    };

    const renderAll = (animate) => {
      $('#g-sub', root).textContent = `${res.name} · ${configSummary(res.config)}`;
      $('#legend', root).innerHTML = legendHTML(res.processes, res.colors);
      $('#engine', root).innerHTML = `${icon('cpu')} Scheduled by the ${res.engine === 'js' ? 'JavaScript port of the engine' : 'C++ engine'} in ${fmt(res.computeUs, 0)} µs`;
      renderViewSeg();
      renderKpis();
      renderTable();
      $('#insights', root).innerHTML = insights(res);
      const data = ganttData(res);
      if (!gantt) gantt = new Gantt($('#gantt', root), data, { mode: view, onHover: highlight });
      else {
        gantt.o.mode = view;
        gantt.setData(data, animate);
      }
    };

    async function onSeg(name, value) {
      if (name === 'view') {
        view = value;
        local.set('sl.view', view);
        gantt.setMode(view);
      } else if (name === 'algo') {
        try {
          const r = await simulate(value);
          if (r !== res) {
            res = r;
            renderAll(true);
          }
        } catch (e) {
          toast(e.message, { type: 'error' });
        }
      }
    }

    wireSegs(root.querySelector('.results-head'), onSeg);
    renderAll(true);

    root.addEventListener('change', (e) => {
      if (e.target.id === 'work') {
        showWork = e.target.checked;
        local.set('sl.work', showWork);
        play(showWork ? 'toggleOn' : 'toggleOff');
        renderTable();
      }
    });
    root.addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (th) {
        const k = th.dataset.sort;
        sort = sort.key === k ? (sort.dir === 1 ? { key: k, dir: -1 } : { key: null, dir: 1 }) : { key: k, dir: 1 };
        play('soft');
        renderTable();
        return;
      }
      const ex = e.target.closest('[data-act="export"]');
      if (ex) {
        menu(ex, [
          { label: 'Download table (CSV)', icon: 'download', onClick: exportCsv },
          { label: 'Download full result (JSON)', icon: 'code', onClick: () => download(`schedlab-${res.algorithm.toLowerCase()}.json`, JSON.stringify(res, null, 2)) },
          { label: 'Copy table to clipboard', icon: 'copy', onClick: copyTable },
        ], { align: 'right', width: 260 });
      }
    });
    root.addEventListener('mouseover', (e) => {
      const tr = e.target.closest('#table tbody tr, .legend-item');
      if (tr) highlight(Number(tr.dataset.p));
    });
    root.addEventListener('mouseout', (e) => {
      const tr = e.target.closest('#table tbody tr, .legend-item');
      if (tr && !tr.contains(e.relatedTarget)) highlight(null);
    });

    const tableRows = () => {
      const head = ['Process', 'Arrival', 'Burst', 'Priority', 'Start', 'Completion', 'Turnaround', 'Waiting', 'Response'];
      const rows = res.processes.map((p) => [p.id, p.arrival, p.burst, p.priority, p.firstRun, p.completion, p.turnaround, p.waiting, p.response]);
      return [head, ...rows, ['Average', '', '', '', '', '', fmt(res.summary.avgTurnaround), fmt(res.summary.avgWaiting), fmt(res.summary.avgResponse)]];
    };
    const exportCsv = () => {
      download(`schedlab-${res.algorithm.toLowerCase()}.csv`, tableRows().map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
      toast('CSV downloaded', { duration: 2000 });
    };
    const copyTable = async () => {
      try {
        await navigator.clipboard.writeText(tableRows().map((r) => r.join('\t')).join('\n'));
        toast('Paste it straight into a spreadsheet or report.', { title: 'Table copied' });
      } catch {
        toast('Clipboard access was blocked by the browser.', { type: 'error' });
      }
    };

    // Keep in sync when the workload or algorithm changes elsewhere (palette, top bar…).
    const refresh = async () => {
      if (!resultIsStale()) return;
      try {
        const r = await ensureResult();
        if (r === res || !isCurrent()) return;
        res = r;
        setSeg(root.querySelector('[data-seg="algo"]'), res.algorithm);
        renderAll(true);
      } catch { /* invalid draft — keep showing the last result */ }
    };
    const off = on('draft', refresh);
    const off2 = on('draft:edit', refresh);

    return () => {
      off();
      off2();
      gantt?.destroy();
    };
  },
};
