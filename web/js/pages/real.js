// Real processes: fork() workers, enforce the schedule with SIGSTOP/SIGCONT or let Linux decide,
// then compare planned vs measured timelines using getrusage()/wait4() data.

import { api } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { segHTML, wireSegs, rangeHTML, wireRanges, toast, countUp } from '../lib/ui.js';
import { $, esc, fmt, procVars, texClass, sleep, plural, local } from '../lib/util.js';
import { state, validateDraft, ensureResult, runReal, on } from '../state.js';
import { ALGO, configSummary } from '../data/algorithms.js';
import { Gantt, legendHTML } from '../components/gantt.js';
import { STATIC } from '../env.js';

let systemCache = null;

const HOW = [
  {
    title: 'Fork and freeze', text: 'One child per process, pinned to a single CPU. Each child stops itself until the scheduler releases it.',
    code: 'pid_t pid = fork();\nif (pid == 0) {\n  sched_setaffinity(0, …);  // one core\n  raise(SIGSTOP);            // wait\n  burn_cpu(burst * unit);    // busy loop\n  _exit(0);\n}',
  },
  {
    title: 'Enforce the plan', text: 'In Enforce mode SchedLab is the scheduler: every Gantt slice becomes a SIGCONT … SIGSTOP pair.',
    code: 'kill(pid, SIGCONT);   // dispatch\nsleep_until(slice_end);\nkill(pid, SIGSTOP);   // preempt\nwaitpid(pid, &st, WUNTRACED);',
  },
  {
    title: 'Or let Linux decide', text: 'In Native mode each child is released at its arrival time and the kernel’s fair scheduler shares the core.',
    code: 'kill(pid, SIGCONT);   // at arrival\n// every 1 ms:\nclock_getcpuclockid(pid, &clk);\nclock_gettime(clk, &cpu_time);',
  },
  {
    title: 'Measure with getrusage', text: 'Real CPU time, context switches and memory come straight from the kernel’s accounting.',
    code: 'struct rusage ru;\nwait4(pid, &status, 0, &ru);  // per child\ngetrusage(RUSAGE_CHILDREN, &all);\n// ru_utime, ru_stime, ru_nivcsw…',
  },
];

const samples = {};
function loadSample(mode) {
  samples[mode] ||= fetch(`samples/real-${mode === 'native' ? 'native' : 'enforce'}.json`).then((r) => {
    if (!r.ok) throw new Error('Recorded run not found');
    return r.json();
  });
  return samples[mode];
}

const REPO = 'https://github.com/fast-na-ana/schedlab';

function staticPanel(opts) {
  return `<div class="rh-r">
    <div class="opt">
      <div class="opt-head"><span class="label">${icon('info')}Runs on your own Linux machine</span></div>
      <div class="opt-desc" style="font-size:12.5px;color:var(--text-2)">This mode forks real Linux processes, which a web page can’t do. You’re on the static GitHub Pages build, so here is a run recorded with the native server. To run your own workloads, clone the project and start the C++ server:</div>
      <code class="mono" style="display:block;font-size:11.5px;line-height:1.6;padding:10px 12px;border-radius:10px;background:var(--surface-3);white-space:pre-wrap;word-break:break-all">git clone ${REPO}\ncd schedlab && make run</code>
      <a class="btn btn-sm" href="${REPO}" target="_blank" rel="noopener" style="justify-self:start">${icon('code')} View source on GitHub</a>
    </div>
    <div class="opt">
      <div class="opt-head"><span class="label">${icon('history')}Recorded run</span></div>
      ${segHTML([{ value: 'enforce', label: 'Enforce schedule' }, { value: 'native', label: 'Native Linux' }], opts.mode, { name: 'mode', block: true })}
      <div class="opt-desc">“Textbook classic” workload · SRTF · 20 ms per time unit.</div>
    </div>
    <button class="btn btn-primary btn-lg" data-act="fork" style="width:100%">${icon('play')} Replay recorded run</button>
  </div>`;
}

export default {
  title: 'Real processes',
  crumb: 'Advanced',
  workload: true,
  hideRun: true,
  async mount(root, { isCurrent }) {
    const opts = state.realOpts;
    let running = false;
    let gPlan = null, gReal = null, liveGantt = null, raf = 0;

    root.innerHTML = `
      <section class="card real-hero">
        <div class="rh-l">
          <div style="display:flex;gap:6px;flex-wrap:wrap"><span class="badge badge-ink">${icon('terminal')} Linux</span><span class="badge mono">fork · SIGSTOP · SIGCONT · wait4 · getrusage</span></div>
          <h2 style="font-size:22px;letter-spacing:-.03em;line-height:1.2">Run the schedule on real processes</h2>
          <p class="muted" style="max-width:640px">SchedLab forks one CPU-bound child per process and pins them all to a single core. <b style="color:var(--text)">Enforce</b> mode turns SchedLab into a user-space scheduler that replays the simulated timeline with signals. <b style="color:var(--text)">Native</b> mode releases each child at its arrival time and lets the Linux kernel choose. Either way, every child’s real CPU usage is measured.</p>
          <div class="sys-chips" id="sys"><span class="skel" style="width:280px;height:22px"></span></div>
          <div class="term" id="term"><span class="d">${STATIC ? '# Static build: press “Replay recorded run” to watch a run captured on Linux' : '# Press “Fork &amp; run” to start the experiment'}</span><span class="caret"></span></div>
        </div>
        ${STATIC ? staticPanel(opts) : `<div class="rh-r">
          <div class="opt"><div class="opt-head"><span class="label">${icon('target')}Mode</span></div>
            ${segHTML([{ value: 'enforce', label: 'Enforce schedule' }, { value: 'native', label: 'Native Linux' }], opts.mode, { name: 'mode', block: true })}
            <div class="opt-desc" id="mode-desc"></div>
          </div>
          <div class="opt" id="algo-opt"><div class="opt-head"><span class="label">${icon('cpu')}Planned with</span><a class="btn btn-sm btn-ghost" href="#/simulate">Change ${icon('arrow-right')}</a></div><span class="badge" id="algo-badge" style="justify-self:start"></span></div>
          ${rangeHTML({ name: 'unitMs', label: 'One time unit', icon: 'clock', value: opts.unitMs, min: 5, max: 100, step: 5, format: (v) => `${v} ms`, scale: ['5 ms', '100 ms'], desc: 'Each unit of burst time becomes this much real CPU time.' })}
          <div class="opt"><div class="opt-head"><span class="label">${icon('hourglass')}Estimated duration</span><b class="mono" id="est"></b></div><div class="progress"><i id="prog"></i></div></div>
          <button class="btn btn-primary btn-lg" data-act="fork" style="width:100%">${icon('fork')} <span id="fork-label">Fork &amp; run</span></button>
        </div>`}
      </section>
      <div id="out" style="display:grid;gap:18px"></div>
      <section class="card">
        <div class="card-head"><div><h2>How it works</h2><div class="sub">The system calls behind this page (see src/realmode.cpp)</div></div></div>
        <div class="how">${HOW.map((h, i) => `<div class="how-step"><span class="n">${i + 1}</span><b>${h.title}</b><p>${h.text}</p><code>${esc(h.code)}</code></div>`).join('')}</div>
      </section>`;

    const term = $('#term', root);
    const out = $('#out', root);
    const prog = $('#prog', root) || document.createElement('i'); // absent in the static build

    const refreshMeta = () => {
      if (STATIC) return;
      const d = state.draft;
      // Any work-conserving schedule (no switch cost) finishes at the same time.
      let end = 0;
      [...d.processes].sort((a, b) => a.arrival - b.arrival).forEach((p) => {
        end = Math.max(end, Number(p.arrival) || 0) + (Number(p.burst) || 0);
      });
      $('#est', root).textContent = `≈ ${fmt((end * opts.unitMs) / 1000, 2)} s`;
      $('#fork-label', root).textContent = `Fork ${plural(d.processes.length, 'process', 'processes')} & run`;
      $('#algo-badge', root).textContent = opts.mode === 'enforce' ? configSummary(d.config) : `${configSummary(d.config)} (reference only)`;
      $('#mode-desc', root).textContent = opts.mode === 'enforce'
        ? 'SchedLab dispatches and preempts each child exactly as the simulated Gantt chart says.'
        : 'Children start at their arrival times; Linux’s own scheduler (EEVDF/CFS) shares the core between them.';
    };
    refreshMeta();

    wireSegs(root.querySelector('.rh-r'), async (name, v) => {
      if (name === 'mode') {
        opts.mode = v;
        local.set('sl.real', opts);
        refreshMeta();
        if (STATIC && !running) {
          state.real = await loadSample(v);
          if (isCurrent()) renderResult(state.real, true);
        }
      }
    });
    wireRanges(root.querySelector('.rh-r'), (name, v) => {
      opts.unitMs = v;
      local.set('sl.real', opts);
      refreshMeta();
    }, { unitMs: (v) => `${v} ms` });

    // system info chips
    (async () => {
      try {
        systemCache ||= STATIC ? (await loadSample('enforce')).system : await api('/api/system');
        const s = systemCache;
        if (!isCurrent()) return;
        if (STATIC) {
          $('#sys', root).innerHTML = [`${icon('history')} Recorded on ${esc(s.os)} ${esc(s.kernel)}`, s.cpuModel ? `${icon('cpu')} ${esc(s.cpuModel)}` : '', `${s.cores} cores`]
            .filter(Boolean).map((c) => `<span class="badge">${c}</span>`).join('');
          return;
        }
        $('#sys', root).innerHTML = [
          `${icon('terminal')} ${esc(s.os)} ${esc(s.kernel)}`,
          s.cpuModel ? `${icon('cpu')} ${esc(s.cpuModel)}` : '',
          `${s.cores} cores`,
          `${icon('target')} workers pinned to CPU ${s.pinnedCpu}`,
          `server pid ${s.pid}`,
        ].filter(Boolean).map((c) => `<span class="badge">${c}</span>`).join('');
      } catch {
        $('#sys', root).innerHTML = '<span class="badge badge-warn">System info unavailable</span>';
      }
    })();

    /* ───── terminal ───── */

    const clearTerm = () => (term.innerHTML = '<span class="caret"></span>');
    const print = (html) => {
      const caret = term.querySelector('.caret') || term.appendChild(Object.assign(document.createElement('span'), { className: 'caret' }));
      caret.insertAdjacentHTML('beforebegin', `<div class="tl">${html}</div>`);
      const lines = term.querySelectorAll('.tl');
      for (let i = 0; i < lines.length - 220; i++) lines[i].remove();
      term.scrollTop = term.scrollHeight;
      play('type', { throttle: 25 });
    };

    /* ───── run ───── */

    async function fork(btn) {
      if (running) return;
      let plan, unit, runner;
      if (STATIC) {
        const sample = await loadSample(opts.mode);
        plan = { ...sample.plan, colors: sample.colors };
        unit = sample.unitMs;
        runner = async () => {
          await sleep(sample.wallMs);
          return sample;
        };
      } else {
        const v = validateDraft();
        if (!v.ok) return toast(v.message, { type: 'error', title: 'Check the process table' });
        if (state.draft.processes.length > 16) return toast('Real mode supports up to 16 processes.', { type: 'warn' });
        unit = opts.unitMs;
        runner = runReal;
      }
      running = true;
      btn.classList.add('loading');
      clearTerm();
      if (!STATIC) {
        try {
          plan = await ensureResult();
        } catch (e) {
          running = false;
          btn.classList.remove('loading');
          return toast(e.message, { type: 'error' });
        }
      }
      const n = plan.processes.length;
      const ids = plan.processes.map((p) => p.id);
      const est = (plan.summary.makespan - (opts.mode === 'native' ? plan.summary.switchTime : 0)) * unit;
      play('run');
      if (STATIC) print(`<span class="d"># replaying a run recorded on ${esc(systemCache?.os || 'Linux')} ${esc(systemCache?.kernel || '')} — browsers can’t fork() processes</span>`);
      print(`<span class="p">$</span> schedlab --real --mode ${opts.mode} --unit ${unit}ms`);

      // Live panel: planned schedule with a real-time playhead.
      out.innerHTML = `<section class="card"><div class="card-head"><div><h2>${STATIC ? 'Replaying a recorded run…' : 'Running on real processes…'}</h2><div class="sub">${opts.mode === 'enforce' ? 'Replaying the planned schedule in real time' : 'Linux is scheduling the workers — planned schedule shown for reference'}</div></div><span class="live-dot" id="live-t">0 ms</span></div><div class="card-body"><div id="g-live"></div></div></section>`;
      const liveData = {
        slices: plan.slices.map((s) => ({ ...s, s: s.s * unit, e: s.e * unit })),
        end: plan.summary.makespan * unit,
        procs: plan.processes.map((p) => ({ id: p.id, arrival: p.arrival * unit, completion: p.completion * unit })),
        colors: plan.colors,
      };
      liveGantt = new Gantt($('#g-live', root), liveData, { mode: 'lanes', axis: 'nice', unit: 'ms', animate: false, minUnitPx: 0 });
      liveGantt.setTime(0);
      liveGantt.host.classList.add('playing');

      const events = opts.mode === 'enforce'
        ? plan.slices.filter((s) => s.p >= 0).map((s) => ({ at: s.s * unit, html: `<span class="d">${fmt(s.s * unit, 0).padStart(6)} ms</span>  <span class="c">SIGCONT</span> → ${esc(ids[s.p])}` }))
        : plan.processes.map((p) => ({ at: p.arrival * unit, html: `<span class="d">${fmt(p.arrival * unit, 0).padStart(6)} ms</span>  <span class="c">SIGCONT</span> → ${esc(p.id)} <span class="d">(arrives, kernel decides)</span>` })).sort((a, b) => a.at - b.at);

      print(`<span class="g">fork()</span> × ${n} → ${n} workers created, each did <span class="c">raise(SIGSTOP)</span>`);
      print(`<span class="g">sched_setaffinity()</span> → all workers pinned to CPU ${systemCache?.pinnedCpu ?? '?'}`);
      print(opts.mode === 'enforce'
        ? `replaying ${plan.slices.filter((s) => s.p >= 0).length} slices with SIGCONT / SIGSTOP …`
        : 'releasing workers at their arrival times; sampling each CPU clock every 1 ms …');
      const t0 = performance.now() + 30;
      let ei = 0;
      const tick = (now) => {
        const ms = Math.max(0, now - t0);
        liveGantt.setTime(Math.min(liveData.end, ms), { follow: false });
        $('#live-t', root).textContent = `${fmt(ms, 0)} ms`;
        prog.style.width = `${Math.min(97, (ms / Math.max(1, est)) * 100)}%`;
        while (ei < events.length && events[ei].at <= ms) print(events[ei++].html);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);

      try {
        const res = await runner();
        state.real = res;
        await sleep(Math.max(0, t0 + liveData.end - performance.now()) + 120);
        cancelAnimationFrame(raf);
        while (ei < events.length) print(events[ei++].html);
        if (!isCurrent()) return;
        prog.style.width = '100%';
        print(`<span class="g">wait4()</span> reaped ${n} children <span class="g">✓</span>`);
        print(`<span class="g">getrusage(RUSAGE_CHILDREN)</span> → user ${fmt(res.childrenUserMs, 1)} ms · sys ${fmt(res.childrenSysMs, 1)} ms`);
        print(`<span class="p">done</span> in ${fmt(res.wallMs, 1)} ms · ${res.signalsSent} signals sent`);
        if (res.warning) print(`<span class="p">warning:</span> ${esc(res.warning)}`);
        liveGantt.destroy();
        liveGantt = null;
        renderResult(res, true);
        play('finish');
      } catch (e) {
        cancelAnimationFrame(raf);
        print(`<span class="p">error:</span> ${esc(e.message)}`);
        out.innerHTML = '';
        toast(e.message, { type: 'error', title: 'Real run failed' });
      } finally {
        running = false;
        btn.classList.remove('loading');
        setTimeout(() => (prog.style.width = '0%'), 1200);
      }
    }

    /* ───── results ───── */

    function renderResult(res, animate) {
      const enforce = res.mode === 'enforce';
      const unit = res.unitMs;
      const P = res.processes;
      const plan = res.plan;
      const colors = res.colors || P.map((_, i) => i);
      const pill = (i) => `<span class="pill"><i class="dot ${texClass(colors[i])}" style="${procVars(colors[i])}"></i>${esc(P[i].id)}</span>`;
      const cpu = (p) => p.userMs + p.sysMs;
      const drift = P.map((p) => p.completionMs - p.plannedCompletionMs);
      const avgDrift = drift.reduce((a, b) => a + b, 0) / P.length;
      const tat = P.map((p) => p.completionMs - p.arrivalMs);
      const avgTat = tat.reduce((a, b) => a + b, 0) / P.length;
      const invol = P.reduce((s, p) => s + p.involuntarySwitches, 0);
      const end = Math.max(plan.summary.makespan * unit, ...res.slices.map((s) => s.e), ...P.map((p) => p.completionMs));

      const tiles = [
        { label: 'Wall-clock time', icon: 'clock', v: res.wallMs, d: 1, unit: 'ms', hint: `plan: ${fmt(plan.summary.makespan * unit, 0)} ms` },
        { label: 'Children CPU time', icon: 'cpu', v: res.childrenUserMs + res.childrenSysMs, d: 1, unit: 'ms', hint: `user ${fmt(res.childrenUserMs, 1)} · sys ${fmt(res.childrenSysMs, 1)}` },
        enforce
          ? { label: 'Avg completion drift', icon: 'activity', v: avgDrift, d: 2, unit: 'ms', hint: `max ${fmt(Math.max(...drift), 2)} ms behind plan` }
          : { label: 'Avg turnaround', icon: 'restart', v: avgTat, d: 1, unit: 'ms', hint: `${ALGO[plan.algorithm].short} plan: ${fmt(plan.summary.avgTurnaround * unit, 0)} ms` },
        { label: 'Signals sent', icon: 'zap', v: res.signalsSent, d: 0, unit: '', hint: enforce ? 'SIGCONT + SIGSTOP pairs' : `${res.samples} CPU-clock samples` },
        { label: 'Involuntary switches', icon: 'swap', v: invol, d: 0, unit: '', hint: 'ru_nivcsw — kernel preemptions' },
      ];

      out.innerHTML = `
        <div class="stats">${tiles.map((t, i) => `<div class="stat"><div class="label">${icon(t.icon)}${t.label}</div><div class="value"><span data-t="${i}">0</span>${t.unit ? `<small>${t.unit}</small>` : ''}</div><div class="hint">${t.hint}</div></div>`).join('')}</div>
        <section class="card">
          <div class="card-head"><div><h2>Planned vs measured ${res.recorded ? `<span class="badge" style="margin-left:6px">${icon('history')} Recorded run</span>` : ''}</h2><div class="sub">${enforce ? 'Real timeline recorded while SchedLab sent each signal' : 'Observed by sampling every worker’s CPU clock once per millisecond'}${res.recorded ? ` · ${esc(res.system?.cpuModel || '')}` : ''}</div></div>${legendHTML(P, colors)}</div>
          <div class="card-body dual-gantt">
            <div class="dg-label">${icon('gantt')} Planned by SchedLab — ${esc(ALGO[plan.algorithm].name)}${enforce ? '' : ' (reference)'}</div>
            <div id="g-plan"></div>
            <div class="dg-label">${icon('cpu')} Measured on Linux — ${enforce ? 'enforced with SIGCONT / SIGSTOP' : 'chosen by the kernel scheduler'}</div>
            <div id="g-real"></div>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h2>Per-process measurements</h2><div class="sub">From wait4() → struct rusage for each child</div></div></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Process</th><th class="num">OS pid</th><th class="num">Arrival</th><th class="num">Planned CPU</th><th class="num">Measured CPU</th><th class="num">First run</th><th class="num">Completion</th>${enforce ? '<th class="num">Drift</th>' : '<th class="num">Turnaround</th><th class="num">Waiting</th>'}<th class="num">Ctx sw (vol / invol)</th><th class="num">Max RSS</th></tr></thead>
            <tbody>${P.map((p, i) => `<tr>
              <td>${pill(i)}</td>
              <td class="num">${p.pid}</td>
              <td class="num">${fmt(p.arrivalMs, 0)} ms</td>
              <td class="num">${fmt(p.plannedCpuMs, 0)} ms</td>
              <td class="num">${fmt(cpu(p), 1)} ms<span class="formula">user ${fmt(p.userMs, 1)} · sys ${fmt(p.sysMs, 1)}</span></td>
              <td class="num">${fmt(p.firstRunMs, 1)} ms${enforce ? `<span class="formula">plan ${fmt(p.plannedFirstRunMs, 0)}</span>` : ''}</td>
              <td class="num">${fmt(p.completionMs, 1)} ms${enforce ? `<span class="formula">plan ${fmt(p.plannedCompletionMs, 0)}</span>` : ''}</td>
              ${enforce
                ? `<td class="num ${drift[i] > 0.5 ? 'delta-pos' : 'delta-neg'}">${drift[i] >= 0 ? '+' : ''}${fmt(drift[i], 2)} ms</td>`
                : `<td class="num">${fmt(tat[i], 1)} ms</td><td class="num">${fmt(Math.max(0, tat[i] - cpu(p)), 1)} ms</td>`}
              <td class="num">${p.voluntarySwitches} / ${p.involuntarySwitches}</td>
              <td class="num">${fmt(p.maxRssKb / 1024, 1)} MB</td>
            </tr>`).join('')}</tbody>
          </table></div>
        </section>`;

      tiles.forEach((t, i) => countUp(out.querySelector(`[data-t="${i}"]`), t.v, { digits: t.d, duration: animate ? 1000 : 1 }));

      gPlan?.destroy();
      gReal?.destroy();
      gPlan = new Gantt($('#g-plan', out), {
        slices: plan.slices.map((s) => ({ ...s, s: s.s * unit, e: s.e * unit })),
        end, procs: plan.processes.map((p) => ({ id: p.id, arrival: p.arrival * unit, completion: p.completion * unit })), colors,
      }, { axis: 'nice', unit: 'ms', minUnitPx: 0, animate, rowLabel: 'Plan' });
      gReal = new Gantt($('#g-real', out), {
        slices: res.slices, end, procs: P.map((p) => ({ id: p.id, arrival: p.arrivalMs, completion: p.completionMs })), colors,
      }, { axis: 'nice', unit: 'ms', minUnitPx: 0, animate, rowLabel: 'Real' });
      [...out.children].forEach((c, i) => c.style.setProperty('--i', i));
    }

    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="fork"]');
      if (b) fork(b);
    });

    if (state.real) renderResult(state.real, false);
    else if (STATIC) loadSample(opts.mode).then((r) => {
      if (!isCurrent() || state.real) return;
      state.real = r;
      renderResult(r, false);
    });
    const off = on('draft', refreshMeta);
    const off2 = on('draft:edit', refreshMeta);
    return () => {
      off();
      off2();
      cancelAnimationFrame(raf);
      liveGantt?.destroy();
      gPlan?.destroy();
      gReal?.destroy();
    };
  },
};
