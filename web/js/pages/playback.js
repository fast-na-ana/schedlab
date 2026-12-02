// Gantt playback: animated timeline with CPU, ready-queue and event-log panels.

import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { segHTML, wireSegs, setSeg, flipList, toast } from '../lib/ui.js';
import { $, esc, fmt, clamp, procVars, texClass, local, reducedMotion } from '../lib/util.js';
import { state, simulate, ensureResult, on, resultIsStale } from '../state.js';
import { ALGOS, ALGO, isPriority, configSummary } from '../data/algorithms.js';
import { Gantt, ganttData } from '../components/gantt.js';
import { loadingHTML, errorHTML } from './results.js';

const EV_ICON = {
  arrive: 'arrive', dispatch: 'play', preempt: 'swap', expire: 'clock', continue: 'restart', complete: 'done',
  demote: 'demote', boost: 'boost', age: 'arrow-up', idle: 'idle', switch: 'swap',
};
const SOUND_RANK = { complete: 5, preempt: 4, expire: 4, demote: 4, switch: 3, dispatch: 2, boost: 3, arrive: 1 };
const SOUND_FOR = { complete: 'complete', preempt: 'preempt', expire: 'preempt', demote: 'preempt', switch: 'dispatch', dispatch: 'dispatch', boost: 'select', arrive: 'arrive' };

const RING = 2 * Math.PI * 52;

export default {
  title: 'Gantt playback',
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

    let view = local.get('sl.pview', 'lanes');
    let speed = local.get('sl.speed', 1);
    let t = 0, playing = false, raf = 0, last = 0, lastK = -1, shown = 0, cpuState = '';
    let gantt, waitedAt, unitsPerSec;

    root.innerHTML = `
      <div class="results-head">
        <div class="algo-tabs">${segHTML(ALGOS.map((a) => ({ value: a.key, label: a.short })), res.algorithm, { name: 'algo' })}</div>
        <div class="info" id="view-seg"></div>
      </div>
      <section class="card gantt-card">
        <div class="card-head"><div><h2 id="pb-title"></h2><div class="sub" id="pb-sub"></div></div><span class="badge" id="pb-badge"></span></div>
        <div class="card-body"><div id="gantt"></div></div>
      </section>
      <div class="transport" data-silent>
        <div class="tbtns">
          <button class="btn btn-ghost btn-icon" data-act="restart" data-tip="Restart (Home)" aria-label="Restart">${icon('restart')}</button>
          <button class="btn btn-ghost btn-icon" data-act="back" data-tip="Step back (←)" aria-label="Step back">${icon('chev-left')}</button>
          <button class="play-btn" data-act="toggle" aria-label="Play">${icon('play')}</button>
          <button class="btn btn-ghost btn-icon" data-act="fwd" data-tip="Step forward (→)" aria-label="Step forward">${icon('chev-right')}</button>
          <button class="btn btn-ghost btn-icon" data-act="end" data-tip="Jump to end (End)" aria-label="Jump to end">${icon('skip-fwd')}</button>
        </div>
        <div class="time-read">t = <b id="tnow">0.0</b><span id="tend"></span></div>
        <div class="scrub"><input type="range" id="scrub" min="0" step="0.01" value="0" aria-label="Timeline position"></div>
        ${segHTML([0.5, 1, 2, 4].map((v) => ({ value: v, label: `${v}×` })), speed, { name: 'speed' })}
      </div>
      <div class="play-grid">
        <section class="card cpu-card">
          <div class="cpu-state"><span style="display:inline-flex;gap:6px;align-items:center;font-weight:600;color:var(--text)">${icon('cpu')} CPU</span><span class="status" id="cpu-status">Idle</span></div>
          <div class="cpu-box" id="cpu-box">
            <div class="cpu-glow" id="cpu-glow"></div>
            <div class="cpu-ring">
              <svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="52"/><circle class="prog" id="ring" cx="60" cy="60" r="52" stroke-dasharray="${RING}" stroke-dashoffset="${RING}"/></svg>
              <div id="cpu-center"></div>
            </div>
          </div>
          <div class="cpu-state" id="cpu-meta"></div>
        </section>
        <section class="card queue-card">
          <div style="display:flex;justify-content:space-between;align-items:center"><h2>Ready queue</h2><span class="faint" style="font-size:12px" id="q-order"></span></div>
          <div id="lanes" style="display:grid;gap:12px"></div>
        </section>
        <section class="card log-card">
          <div class="card-head" style="min-height:52px;padding-bottom:6px"><div><h2>Event log</h2></div><span class="badge" id="ev-count">0</span></div>
          <div class="log" id="log"></div>
        </section>
      </div>
      <section class="card">
        <div class="card-head"><div><h2>Process states</h2><div class="sub">Live values at the current time</div></div></div>
        <div class="table-wrap" id="ptable"></div>
      </section>`;

    const el = {
      tnow: $('#tnow', root), tend: $('#tend', root), scrub: $('#scrub', root), toggle: root.querySelector('[data-act="toggle"]'),
      ring: $('#ring', root), center: $('#cpu-center', root), status: $('#cpu-status', root), glow: $('#cpu-glow', root),
      meta: $('#cpu-meta', root), lanes: $('#lanes', root), log: $('#log', root), evCount: $('#ev-count', root), ptable: $('#ptable', root),
      box: $('#cpu-box', root),
    };

    const pill = (i) => i == null || i < 0 ? '' : `<span class="pill"><i class="dot ${texClass(res.colors[i])}" style="${procVars(res.colors[i])}"></i>${esc(res.processes[i].id)}</span>`;

    const evText = (e) => {
      const P = pill;
      switch (e.type) {
        case 'arrive': return `${P(e.p)} arrives`;
        case 'dispatch': return `${P(e.p)} gets the CPU`;
        case 'preempt': {
          const why = res.algorithm === 'SRTF' ? 'shorter remaining time' : res.algorithm === 'MLFQ' ? 'higher queue' : 'higher priority';
          return e.a >= 0 ? `${P(e.p)} preempted by ${P(e.a)} <span class="faint">(${why})</span>` : `${P(e.p)} preempted`;
        }
        case 'expire': return `${P(e.p)} used its quantum → back of ${res.algorithm === 'MLFQ' ? `Q${e.a}` : 'the queue'}`;
        case 'continue': return `${P(e.p)} quantum expired, nobody waiting — keeps running`;
        case 'complete': return `${P(e.p)} completes`;
        case 'demote': return `${P(e.p)} demoted Q${e.a} → Q${e.b}`;
        case 'boost': return 'Priority boost — everyone back to Q0';
        case 'age': return `${P(e.p)} ages: priority ${e.a} → ${e.b}`;
        case 'idle': return 'CPU idle — nothing is ready';
        case 'switch': return `Context switch ${P(e.a)} → ${P(e.p)}`;
        default: return e.type;
      }
    };

    /* ───── setup per result ───── */

    const setup = () => {
      const n = res.processes.length;
      const M = res.summary.makespan;
      unitsPerSec = clamp(M / 12, 1.2, 8);
      waitedAt = res.processes.map(() => new Array(M + 2).fill(0));
      for (let i = 0; i < n; i++) {
        const p = res.processes[i];
        for (let k = 0; k <= M; k++) {
          const snap = res.snapshots[Math.min(k, res.snapshots.length - 1)];
          const waiting = p.arrival <= k && p.completion > k && snap.run !== i;
          waitedAt[i][k + 1] = waitedAt[i][k] + (waiting ? 1 : 0);
        }
      }
      $('#pb-title', root).textContent = ALGO[res.algorithm].name;
      $('#pb-sub', root).textContent = `${configSummary(res.config)} · ${n} processes · makespan ${M}`;
      $('#pb-badge', root).innerHTML = `${icon('cpu')} ${fmt(res.computeUs, 0)} µs in ${res.engine === 'js' ? 'JavaScript' : 'C++'}`;
      el.tend.textContent = ` / ${M}`;
      el.scrub.max = M;
      const order = res.algorithm === 'SJF' || res.algorithm === 'SRTF' ? 'sorted by remaining time' : isPriority(res.algorithm) ? 'sorted by priority' : 'first in, first out';
      $('#q-order', root).textContent = order;

      const levels = res.algorithm === 'MLFQ' ? res.config.mlfq.quanta : [null];
      el.lanes.innerHTML = levels.map((q, L) => `
        <div class="queue-lane">
          ${levels.length > 1 ? `<div class="queue-lane-head"><b>Q${L}</b><span>${q ? `RR · q = ${q}` : 'FCFS'}</span></div>` : ''}
          <div class="queue" data-lane="${L}"></div>
        </div>`).join('');

      const opts = [{ value: 'timeline', label: 'CPU', icon: 'cpu' }, { value: 'lanes', label: 'Per process', icon: 'gantt' }];
      if (res.algorithm === 'MLFQ') opts.push({ value: 'queues', label: 'Queues', icon: 'layers' });
      if (view === 'queues' && res.algorithm !== 'MLFQ') view = 'lanes';
      $('#view-seg', root).innerHTML = segHTML(opts, view, { name: 'view' });
      wireSegs($('#view-seg', root), onSeg);

      const data = ganttData(res);
      if (!gantt) gantt = new Gantt($('#gantt', root), data, { mode: view, animate: false });
      else {
        gantt.o.mode = view;
        gantt.setData(data);
      }
      shown = 0;
      lastK = -1;
      cpuState = '';
      el.log.innerHTML = '';
      seek(0);
    };

    /* ───── per-frame / per-tick updates ───── */

    const renderTick = (k) => {
      const M = res.summary.makespan;
      const snap = res.snapshots[Math.min(k, res.snapshots.length - 1)];
      const done = k >= M;

      // ready queues
      el.lanes.querySelectorAll('.queue').forEach((qEl) => {
        const L = Number(qEl.dataset.lane);
        const ids = done ? [] : snap.q[L] || [];
        const firstLane = snap.q.findIndex((q) => q.length);
        flipList(qEl, ids.map((p, idx) => ({
          key: p,
          cls: idx === 0 && L === firstLane ? 'next' : '',
          html: `<i class="dot ${texClass(res.colors[p])}" style="${procVars(res.colors[p])}"></i>${esc(res.processes[p].id)}<small>${snap.rem[p]}u${snap.pr ? ` · p${snap.pr[p]}` : ''}</small>${idx === 0 && L === firstLane ? '<span class="next-tag">next</span>' : ''}`,
        })), { emptyHTML: `<span class="queue-empty">${done ? 'All processes finished' : 'Empty'}</span>` });
      });

      // process table
      el.ptable.innerHTML = `<table class="table"><thead><tr>
          <th>Process</th><th>State</th><th>Remaining</th><th class="num">Waited</th><th class="num">Response</th><th class="num">Completion</th>${res.algorithm === 'MLFQ' ? '<th class="num">Queue</th>' : ''}${snap.pr ? '<th class="num">Priority</th>' : ''}
        </tr></thead><tbody>${res.processes.map((p, i) => {
          let st, cls;
          if (p.arrival > k) { st = 'Not arrived'; cls = ''; }
          else if (p.completion <= k) { st = 'Done'; cls = 'done'; }
          else if (snap.run === i) { st = 'Running'; cls = 'running'; }
          else if (snap.sw === i) { st = 'Switching in'; cls = 'switch'; }
          else { st = 'Waiting'; cls = 'ready'; }
          const rem = p.completion <= k ? 0 : snap.rem[i];
          const started = p.firstRun >= 0 && p.firstRun <= k;
          return `<tr><td>${pill(i)}</td><td><span class="status ${cls}">${st}</span></td>
            <td><span class="rem-bar"><i style="width:${(rem / p.burst) * 100}%;${procVars(res.colors[i])}"></i></span><span class="mono" style="font-size:12px">${rem}/${p.burst}</span></td>
            <td class="num">${waitedAt[i][Math.min(k, M)]}</td>
            <td class="num">${started ? p.response : '—'}</td>
            <td class="num">${p.completion <= k ? p.completion : '—'}</td>
            ${res.algorithm === 'MLFQ' ? `<td class="num">${p.arrival <= k && p.completion > k ? 'Q' + snap.lv[i] : '—'}</td>` : ''}
            ${snap.pr ? `<td class="num">${snap.pr[i]}</td>` : ''}</tr>`;
        }).join('')}</tbody></table>`;

      // event log
      const count = res.events.filter((e) => e.t <= k).length;
      if (count < shown) {
        el.log.innerHTML = '';
        shown = 0;
      }
      if (count > shown) {
        const fresh = res.events.slice(shown, count);
        const frag = fresh.map((e) => `<div class="log-item"><span class="lt">t=${e.t}</span><span class="li">${icon(EV_ICON[e.type] || 'info')}</span><span class="lm">${evText(e)}</span></div>`).reverse().join('');
        el.log.insertAdjacentHTML('afterbegin', frag);
        while (el.log.children.length > 160) el.log.lastElementChild.remove();
        if (playing) {
          const top = fresh.reduce((b, e) => ((SOUND_RANK[e.type] || 0) > (SOUND_RANK[b?.type] || 0) ? e : b), null);
          if (top && SOUND_FOR[top.type]) play(SOUND_FOR[top.type], { throttle: 60 });
        }
        shown = count;
      }
      if (!shown) el.log.innerHTML = '<div class="log-empty">Events appear here as the schedule plays.</div>';
      el.evCount.textContent = `${shown} / ${res.events.length}`;
    };

    const renderCpu = (k, frac) => {
      const M = res.summary.makespan;
      const snap = res.snapshots[Math.min(k, res.snapshots.length - 1)];
      let key, center, status, statusCls, color = 'var(--text-3)', progress = 0, meta;
      if (k >= M) {
        key = 'done';
        center = `<div class="cpu-proc">${icon('done')}<b style="font-size:16px;margin-top:4px">Done</b><span>makespan ${M}</span></div>`;
        status = 'Finished'; statusCls = 'done'; progress = 1; color = 'var(--good)';
        meta = `<span>${res.processes.length} processes completed</span><span class="mono">avg wait ${fmt(res.summary.avgWaiting)}</span>`;
      } else if (snap.run >= 0) {
        const i = snap.run;
        const p = res.processes[i];
        key = `run-${i}`;
        center = `<div class="cpu-proc"><b>${esc(p.id)}</b><span id="cpu-rem"></span></div>`;
        status = 'Running'; statusCls = 'running';
        color = `var(--p${res.colors[i] % 8})`;
        const executed = p.burst - snap.rem[i] + frac;
        progress = executed / p.burst;
        meta = `<span>Burst ${p.burst}${res.algorithm === 'MLFQ' ? ` · Q${snap.lv[i]}` : ''}${snap.pr ? ` · priority ${snap.pr[i]}` : ''}</span><span class="mono">${fmt(executed, 1)} / ${p.burst}</span>`;
      } else if (snap.sw >= 0) {
        key = `sw-${snap.sw}`;
        center = `<div class="cpu-proc"><b style="font-size:15px">CS</b><span>→ ${esc(res.processes[snap.sw].id)}</span></div>`;
        status = 'Switching'; statusCls = 'switch'; progress = frac;
        meta = `<span>Context switch</span><span class="mono">${res.config.contextSwitch}u overhead</span>`;
      } else {
        key = 'idle';
        center = '<span class="cpu-idle">IDLE</span>';
        status = 'Idle'; statusCls = '';
        meta = `<span>Waiting for the next arrival</span><span></span>`;
      }
      if (key !== cpuState) {
        cpuState = key;
        el.center.innerHTML = center;
        el.status.textContent = status;
        el.status.className = `status ${statusCls}`;
        el.ring.style.stroke = color;
        el.box.style.setProperty('--c', key.startsWith('run') ? color : 'transparent');
      }
      el.meta.innerHTML = meta;
      el.ring.setAttribute('stroke-dashoffset', String(RING * (1 - clamp(progress, 0, 1))));
      const remEl = el.center.querySelector('#cpu-rem');
      if (remEl && snap.run >= 0) remEl.textContent = `${fmt(Math.max(0, snap.rem[snap.run] - frac), 1)} left`;
    };

    const update = (force = false) => {
      const M = res.summary.makespan;
      const k = Math.min(Math.floor(t + 1e-9), M);
      const frac = k >= M ? 0 : t - k;
      gantt.setTime(t);
      el.scrub.value = t;
      el.scrub.style.setProperty('--pct', `${(t / M) * 100}%`);
      el.tnow.textContent = fmt(t, 1).includes('.') ? fmt(t, 1) : `${fmt(t, 1)}.0`;
      if (k !== lastK || force) {
        lastK = k;
        renderTick(k);
      }
      renderCpu(k, frac);
    };

    const seek = (to) => {
      t = clamp(to, 0, res.summary.makespan);
      update(true);
    };

    const setPlaying = (on) => {
      playing = on;
      el.toggle.innerHTML = icon(on ? 'pause' : 'play');
      el.toggle.setAttribute('aria-label', on ? 'Pause' : 'Play');
      gantt.host.classList.toggle('playing', on);
      cancelAnimationFrame(raf);
      if (on) {
        if (t >= res.summary.makespan) seek(0);
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    function frame(now) {
      if (!playing) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t = Math.min(res.summary.makespan, t + dt * unitsPerSec * speed);
      update();
      if (t >= res.summary.makespan) {
        setPlaying(false);
        play('finish');
        return;
      }
      raf = requestAnimationFrame(frame);
    }

    const stepBy = (d) => {
      setPlaying(false);
      const target = d > 0 ? Math.floor(t + 1e-6) + 1 : Math.ceil(t - 1e-6) - 1;
      seek(target);
      play('type');
    };

    async function onSeg(name, value) {
      if (name === 'speed') {
        speed = Number(value);
        local.set('sl.speed', speed);
      } else if (name === 'view') {
        view = value;
        local.set('sl.pview', view);
        gantt.setMode(view);
      } else if (name === 'algo') {
        setPlaying(false);
        try {
          const r = await simulate(value);
          if (r !== res) {
            res = r;
            setup();
            setTimeout(() => setPlaying(true), 350);
          }
        } catch (e) {
          toast(e.message, { type: 'error' });
        }
      }
    }

    wireSegs(root.querySelector('.results-head'), onSeg);
    wireSegs(root.querySelector('.transport'), onSeg);

    root.addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (a === 'toggle') {
        play(playing ? 'toggleOff' : 'toggleOn');
        setPlaying(!playing);
      } else if (a === 'restart') { setPlaying(false); seek(0); play('soft'); }
      else if (a === 'end') { setPlaying(false); seek(res.summary.makespan); play('soft'); }
      else if (a === 'back') stepBy(-1);
      else if (a === 'fwd') stepBy(1);
    });
    el.scrub.addEventListener('input', () => {
      setPlaying(false);
      t = Number(el.scrub.value);
      update();
    });

    const onKey = (e) => {
      if (e.target.closest('input:not([type=range]), textarea, select, .modal-layer') || e.metaKey || e.ctrlKey) return;
      if (e.key === ' ') { e.preventDefault(); play(playing ? 'toggleOff' : 'toggleOn'); setPlaying(!playing); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepBy(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepBy(-1); }
      else if (e.key === 'Home') { e.preventDefault(); setPlaying(false); seek(0); }
      else if (e.key === 'End') { e.preventDefault(); setPlaying(false); seek(res.summary.makespan); }
    };
    document.addEventListener('keydown', onKey);

    setup();
    const autoplay = setTimeout(() => {
      if (isCurrent() && !reducedMotion()) setPlaying(true);
    }, 700);

    const refresh = async () => {
      if (!resultIsStale()) return;
      try {
        const r = await ensureResult();
        if (r === res || !isCurrent()) return;
        res = r;
        setPlaying(false);
        setSeg(root.querySelector('[data-seg="algo"]'), res.algorithm);
        setup();
      } catch { /* keep last */ }
    };
    const offs = [on('draft', refresh), on('draft:edit', refresh)];

    return () => {
      clearTimeout(autoplay);
      playing = false;
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      offs.forEach((f) => f());
      gantt?.destroy();
    };
  },
};
