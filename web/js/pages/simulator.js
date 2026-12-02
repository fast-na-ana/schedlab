// Process input: editable process table, algorithm picker and per-algorithm options.

import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { menu, toast, confirmDialog, rangeHTML, wireRanges, segHTML, wireSegs } from '../lib/ui.js';
import { $, esc, clamp, procVars, texClass, fmt, modKey, plural } from '../lib/util.js';
import { state, on, emit, updateDraft, validateDraft, makeProcess, nextColor, nextId } from '../state.js';
import { ALGOS, ALGO, isPriority } from '../data/algorithms.js';
import { PRESETS } from '../data/presets.js';
import { workloadHTML } from '../components/gantt.js';
import { loadPreset, randomWorkload, importDraft, exportDraft, newScenario } from '../actions.js';

const FIELDS = {
  arrival: { min: 0, max: 1000 },
  burst: { min: 1, max: 200 },
  priority: { min: 0, max: 99 },
};

const numHTML = (f, v, muted = false) =>
  `<div class="stepper ${muted ? 'muted-col' : ''}" data-num="${f}">
    <button type="button" tabindex="-1" data-step="-1" aria-label="Decrease ${f}">${icon('minus')}</button>
    <input type="number" inputmode="numeric" data-f="${f}" value="${esc(v)}" min="${FIELDS[f].min}" max="${FIELDS[f].max}" step="1" aria-label="${f}">
    <button type="button" tabindex="-1" data-step="1" aria-label="Increase ${f}">${icon('plus')}</button>
  </div>`;

const rowHTML = (p, enter = false) => `
  <div class="prow ${enter ? 'enter' : ''}" data-key="${p.key}">
    <span class="pdot ${texClass(p.c)}" style="${procVars(p.c)}"></span>
    <input class="pin" data-f="id" value="${esc(p.id)}" maxlength="12" aria-label="Process name" spellcheck="false" autocomplete="off">
    ${numHTML('arrival', p.arrival)}
    ${numHTML('burst', p.burst)}
    ${numHTML('priority', p.priority, !isPriority(state.draft.config.algorithm))}
    <button type="button" class="row-del" data-act="del" aria-label="Remove ${esc(p.id)}" data-tip="Remove">${icon('trash')}</button>
  </div>`;

export default {
  title: 'Process input',
  crumb: 'Simulate',
  workload: true,
  mount(root) {
    root.innerHTML = `
      <div class="sim-grid">
        <div class="sim-main">
        <section class="card">
          <div class="card-head">
            <div><h2>Processes <span class="badge" id="pcount" style="margin-left:6px"></span></h2><div class="sub">Arrival time, CPU burst and priority for each job</div></div>
            <div class="actions">
              <button class="btn btn-sm" data-act="presets">${icon('book')}<span class="lbl">Presets</span>${icon('chev-down')}</button>
              <button class="btn btn-sm btn-icon" data-act="random" data-tip="Random workload">${icon('dice')}</button>
              <button class="btn btn-sm btn-icon" data-act="more" data-tip="More options" aria-label="More options">${icon('more')}</button>
            </div>
          </div>
          <div class="ptable">
            <div class="ptable-head">
              <span></span><span>Process</span>
              <span data-tip="When the process enters the ready queue">${icon('arrive')}Arrival</span>
              <span data-tip="CPU time the process needs">${icon('cpu')}Burst</span>
              <span data-tip="Used by priority scheduling">${icon('flag')}Priority <small class="faint" id="prio-hint"></small></span>
              <span></span>
            </div>
            <div class="ptable-body" id="rows"></div>
            <button type="button" class="add-row" data-act="add">${icon('plus')} Add process</button>
          </div>
          <div class="form-error hidden" id="ferr">${icon('alert')}<span></span></div>
          <div class="wl-foot">
            <div class="wl-stats" id="wl-stats"></div>
            <div id="wl"></div>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h2>Options</h2><div class="sub" id="opts-sub">Tune the selected scheduler</div></div></div>
          <div class="opts" id="opts"></div>
        </section>
        </div>

        <aside class="sim-side">
          <section class="card">
            <div class="card-head"><div><h2>Algorithm</h2><div class="sub" id="algo-sub"></div></div></div>
            <div class="algo-list" role="radiogroup" aria-label="Scheduling algorithm">
              ${ALGOS.map((a) => `
                <button type="button" class="algo-opt" role="radio" data-algo="${a.key}" aria-checked="false" data-silent>
                  <span class="ao-code">${a.code}</span>
                  <span><b>${a.name}</b><small>${a.preemptive ? 'Preemptive' : 'Non-preemptive'} · ${a.tagline}</small></span>
                  <span class="check">${icon('check')}</span>
                </button>`).join('')}
            </div>
          </section>
          <div class="run-stack">
            <button class="btn btn-primary btn-lg" data-act="run" id="run-btn">${icon('zap')} Run simulation <span class="kbd-hint"><kbd>${modKey === '⌘' ? '⌘' : 'Ctrl'}</kbd><kbd>↵</kbd></span></button>
            <div class="grid cols-2" style="gap:8px">
              <a class="btn" href="#/gantt">${icon('play')} Playback</a>
              <a class="btn" href="#/compare">${icon('compare')} Compare all</a>
            </div>
          </div>
        </aside>
      </div>`;

    const rowsEl = $('#rows', root);
    const optsEl = $('#opts', root);

    /* ───── rendering ───── */

    const renderRows = () => {
      rowsEl.innerHTML = state.draft.processes.map((p) => rowHTML(p)).join('');
      if (!state.draft.processes.length) {
        rowsEl.innerHTML = `<div class="empty" style="padding:28px">${icon('cpu')}<p>No processes yet — add one or load a preset.</p></div>`;
      }
    };

    const renderAlgo = () => {
      const key = state.draft.config.algorithm;
      root.querySelectorAll('.algo-opt').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.algo === key)));
      $('#algo-sub', root).textContent = ALGO[key].preemptive ? 'Preemptive' : 'Non-preemptive';
      root.querySelectorAll('[data-num="priority"]').forEach((n) => n.classList.toggle('muted-col', !isPriority(key)));
      $('#prio-hint', root).textContent = isPriority(key) ? (state.draft.config.priorityOrder === 'low' ? '(low = urgent)' : '(high = urgent)') : '';
    };

    const renderOptions = () => {
      const c = state.draft.config;
      const a = ALGO[c.algorithm];
      let html = `<div class="opt"><div class="opt-desc" style="font-size:12.5px;color:var(--text-2);padding:12px 14px;border-radius:12px;background:var(--surface-2);border:1px solid var(--border)">${icon('info')} ${a.blurb}</div></div>`;
      if (c.algorithm === 'RR') {
        html += rangeHTML({
          name: 'quantum', label: 'Time quantum', icon: 'clock', value: c.quantum, min: 1, max: 12,
          format: (v) => `${v} ${v === 1 ? 'unit' : 'units'}`, scale: ['1', '12'],
          desc: 'How long a process may run before it goes to the back of the ready queue.',
        });
      }
      if (isPriority(c.algorithm)) {
        html += `<div class="opt"><div class="opt-head"><span class="label">${icon('flag')}Priority order</span></div>
          ${segHTML([{ value: 'low', label: 'Lower number wins' }, { value: 'high', label: 'Higher number wins' }], c.priorityOrder, { name: 'priorityOrder', block: true })}</div>`;
        html += rangeHTML({
          name: 'aging', label: 'Aging', icon: 'arrow-up', value: c.aging, min: 0, max: 20,
          format: (v) => (v ? `every ${v}` : 'Off'), scale: ['Off', '20'],
          desc: 'Raise a waiting process’s priority by one step every N time units, so nothing starves.',
        });
      }
      if (c.algorithm === 'MLFQ') {
        const q = c.mlfq.quanta;
        html += `<div class="opt wide">
          <div class="opt-head"><span class="label">${icon('layers')}Queues</span>
            <div class="mlfq-actions">
              <button type="button" class="btn btn-sm btn-icon" data-act="mlfq-remove" data-tip="Remove last queue" ${q.length <= 2 ? 'disabled' : ''}>${icon('minus')}</button>
              <button type="button" class="btn btn-sm btn-icon" data-act="mlfq-add" data-tip="Add a queue" ${q.length >= 5 ? 'disabled' : ''}>${icon('plus')}</button>
            </div>
          </div>
          <div class="mlfq-levels">
            ${q.map((v, L) => {
              const last = L === q.length - 1;
              const ctrl = last
                ? `<div style="display:flex;gap:6px;align-items:center">${segHTML([{ value: 'fcfs', label: 'FCFS' }, { value: 'rr', label: 'RR' }], v ? 'rr' : 'fcfs', { name: 'mlfq-last' })}${v ? mlfqStepper(L, v) : ''}</div>`
                : mlfqStepper(L, v);
              return `<div class="mlfq-level"><span class="q">Q${L}</span><span class="qd">${L === 0 ? 'Highest · ' : last ? 'Lowest · ' : ''}${last && !v ? 'runs to completion' : `RR, q = ${v}`}</span>${ctrl}</div>`;
            }).join('')}
          </div>
          <div class="opt-desc">New processes enter Q0. Using a whole slice demotes a process one level; a non-empty higher queue always preempts a lower one.</div>
        </div>`;
        html += rangeHTML({
          name: 'boost', label: 'Priority boost', icon: 'boost', value: c.mlfq.boost, min: 0, max: 50,
          format: (v) => (v ? `every ${v}` : 'Off'), scale: ['Off', '50'],
          desc: 'Periodically move every process back to Q0 so long jobs are never starved.',
        });
      }
      html += rangeHTML({
        name: 'contextSwitch', label: 'Context-switch cost', icon: 'swap', value: c.contextSwitch, min: 0, max: 5,
        format: (v) => (v ? `${v} ${v === 1 ? 'unit' : 'units'}` : 'Free'), scale: ['0', '5'],
        desc: 'CPU time lost each time the scheduler switches to a different process.',
      });
      optsEl.innerHTML = html;
      wireRanges(optsEl, onRange, {
        quantum: (v) => `${v} ${v === 1 ? 'unit' : 'units'}`,
        aging: (v) => (v ? `every ${v}` : 'Off'),
        boost: (v) => (v ? `every ${v}` : 'Off'),
        contextSwitch: (v) => (v ? `${v} ${v === 1 ? 'unit' : 'units'}` : 'Free'),
      });
      wireSegs(optsEl, onSeg);
    };

    const mlfqStepper = (L, v) => `<div class="stepper" data-mlfq="${L}">
        <button type="button" tabindex="-1" data-step="-1" aria-label="Decrease">${icon('minus')}</button>
        <input type="number" value="${v}" min="1" max="20" data-mlfq-input="${L}" aria-label="Quantum for Q${L}">
        <button type="button" tabindex="-1" data-step="1" aria-label="Increase">${icon('plus')}</button></div>`;

    const renderDerived = () => {
      const procs = state.draft.processes;
      const valid = procs.filter((p) => Number.isFinite(Number(p.burst)) && Number.isFinite(Number(p.arrival)));
      const total = valid.reduce((s, p) => s + Number(p.burst), 0);
      const last = valid.length ? Math.max(...valid.map((p) => Number(p.arrival))) : 0;
      $('#pcount', root).textContent = String(procs.length);
      $('#wl-stats', root).innerHTML = [
        ['Processes', procs.length],
        ['Total burst', total],
        ['Avg burst', valid.length ? fmt(total / valid.length, 1) : '—'],
        ['Last arrival', `t = ${last}`],
      ].map(([l, v]) => `<div class="wl-stat"><span>${l}</span><b>${v}</b></div>`).join('');
      $('#wl', root).innerHTML = workloadHTML(valid, { size: 'lg' });
      const addBtn = root.querySelector('[data-act="add"]');
      addBtn.disabled = procs.length >= 32;

      // validation
      const v = validateDraft();
      root.querySelectorAll('.prow').forEach((row) => {
        const errs = v.errors[row.dataset.key] || {};
        row.querySelector('.pin').classList.toggle('invalid', !!errs.id);
        row.querySelector('.pin').toggleAttribute('data-tip', !!errs.id);
        if (errs.id) row.querySelector('.pin').dataset.tip = errs.id;
        for (const f of Object.keys(FIELDS)) {
          const n = row.querySelector(`[data-num="${f}"]`);
          n.classList.toggle('invalid', !!errs[f]);
          if (errs[f]) n.dataset.tip = errs[f];
          else n.removeAttribute('data-tip');
        }
      });
      const ferr = $('#ferr', root);
      ferr.classList.toggle('hidden', v.ok);
      ferr.querySelector('span').textContent = v.message;
      $('#run-btn', root).disabled = !v.ok;
    };

    const renderAll = () => {
      renderRows();
      renderAlgo();
      renderOptions();
      renderDerived();
    };

    /* ───── editing ───── */

    const findProc = (row) => state.draft.processes.find((p) => p.key === row.dataset.key);

    const commit = () => {
      renderDerived();
      emit('draft:edit');
    };

    const setField = (row, f, raw) => {
      const p = findProc(row);
      if (!p) return;
      updateDraft((d) => {
        if (f === 'id') p.id = raw;
        else p[f] = raw === '' || !/^-?\d+$/.test(String(raw).trim()) ? raw : Number(raw);
      }, { silent: true });
      if (f === 'id') row.querySelector('.row-del').setAttribute('aria-label', `Remove ${raw}`);
      commit();
    };

    const addRow = (focusField = 'arrival') => {
      const procs = state.draft.processes;
      if (procs.length >= 32) {
        toast('The simulator supports up to 32 processes.', { type: 'warn' });
        return;
      }
      const lastP = procs.at(-1);
      const p = makeProcess(nextId(procs), lastP ? Number(lastP.arrival) + 1 || 0 : 0, 3, 2, nextColor(procs));
      updateDraft((d) => d.processes.push(p), { silent: true });
      if (procs.length === 1) rowsEl.innerHTML = '';
      rowsEl.insertAdjacentHTML('beforeend', rowHTML(p, true));
      const row = rowsEl.lastElementChild;
      row.querySelector(`[data-f="${focusField}"]`)?.focus();
      row.querySelector(`[data-f="${focusField}"]`)?.select?.();
      play('pop');
      commit();
    };

    const removeRow = (row) => {
      const procs = state.draft.processes;
      const idx = procs.findIndex((p) => p.key === row.dataset.key);
      if (idx < 0) return;
      const removed = procs[idx];
      row.style.height = row.offsetHeight + 'px';
      row.classList.add('leave');
      play('remove');
      updateDraft((d) => d.processes.splice(idx, 1), { silent: true });
      setTimeout(() => {
        row.remove();
        if (!state.draft.processes.length) renderRows();
        commit();
      }, 260);
      toast(`${removed.id} removed from the workload.`, {
        type: 'info',
        title: 'Process removed',
        sound: false,
        action: {
          label: 'Undo',
          fn: () => {
            updateDraft((d) => d.processes.splice(Math.min(idx, d.processes.length), 0, removed), { silent: true });
            renderRows();
            rowsEl.querySelector(`[data-key="${removed.key}"]`)?.classList.add('enter');
            play('pop');
            commit();
          },
        },
      });
    };

    const step = (btn) => {
      const num = btn.closest('.stepper');
      const input = num.querySelector('input');
      const dir = Number(btn.dataset.step);
      const min = Number(input.min), max = Number(input.max);
      const cur = Number.isFinite(Number(input.value)) && input.value !== '' ? Number(input.value) : min;
      const next = clamp(Math.round(cur) + dir, min, max);
      if (next === cur && input.value !== '') {
        play('warn', { throttle: 200 });
        return;
      }
      input.value = next;
      input.classList.remove('tick');
      void input.offsetWidth;
      input.classList.add('tick');
      play('type');
      if (num.dataset.mlfq != null) onMlfqInput(Number(num.dataset.mlfq), next);
      else setField(btn.closest('.prow'), num.dataset.num, next);
    };

    function onRange(name, v) {
      updateDraft((d) => {
        if (name === 'boost') d.config.mlfq.boost = v;
        else d.config[name] = v;
      }, { silent: true });
      emit('draft:edit');
    }

    function onSeg(name, value) {
      if (name === 'priorityOrder') {
        updateDraft((d) => (d.config.priorityOrder = value), { silent: true });
        renderAlgo();
      } else if (name === 'mlfq-last') {
        updateDraft((d) => {
          const q = d.config.mlfq.quanta;
          q[q.length - 1] = value === 'rr' ? Math.max(q[q.length - 2] * 2, 2) : 0;
        }, { silent: true });
        renderOptions();
      }
      emit('draft:edit');
    }

    function onMlfqInput(L, v) {
      updateDraft((d) => (d.config.mlfq.quanta[L] = clamp(v, 1, 20)), { silent: true });
      const desc = optsEl.querySelectorAll('.mlfq-level .qd')[L];
      if (desc) desc.textContent = `${L === 0 ? 'Highest · ' : L === state.draft.config.mlfq.quanta.length - 1 ? 'Lowest · ' : ''}RR, q = ${clamp(v, 1, 20)}`;
      emit('draft:edit');
    }

    /* ───── events ───── */

    root.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.f) setField(t.closest('.prow'), t.dataset.f, t.value);
      else if (t.dataset.mlfqInput != null && t.value !== '') onMlfqInput(Number(t.dataset.mlfqInput), Number(t.value));
    });

    root.addEventListener('focusout', (e) => {
      const t = e.target;
      if (t.dataset.f && t.dataset.f !== 'id' && t.value === '') {
        t.value = FIELDS[t.dataset.f].min;
        setField(t.closest('.prow'), t.dataset.f, Number(t.value));
      }
      if (t.dataset.f === 'id' && t.value !== t.value.trim()) {
        t.value = t.value.trim();
        setField(t.closest('.prow'), 'id', t.value);
      }
    });

    root.addEventListener('keydown', (e) => {
      const t = e.target;
      if (e.key !== 'Enter' || !t.dataset.f || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const row = t.closest('.prow');
      const next = row.nextElementSibling;
      if (next?.classList.contains('prow')) {
        const target = next.querySelector(`[data-f="${t.dataset.f}"]`);
        target.focus();
        target.select?.();
      } else {
        addRow(t.dataset.f === 'id' ? 'id' : 'arrival');
      }
    });

    // press-and-hold steppers
    let holdTimer = null, holdInterval = null;
    const stopHold = () => {
      clearTimeout(holdTimer);
      clearInterval(holdInterval);
    };
    root.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('[data-step]');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      step(btn);
      holdTimer = setTimeout(() => (holdInterval = setInterval(() => step(btn), 70)), 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => root.addEventListener(ev, stopHold));

    root.addEventListener('click', (e) => {
      const algoBtn = e.target.closest('.algo-opt');
      if (algoBtn) {
        if (algoBtn.dataset.algo === state.draft.config.algorithm) return;
        updateDraft((d) => (d.config.algorithm = algoBtn.dataset.algo), { silent: true });
        play('select');
        renderAlgo();
        renderOptions();
        emit('draft:edit');
        return;
      }
      const t = e.target.closest('[data-act]');
      if (!t) return;
      const act = t.dataset.act;
      if (act === 'add') addRow();
      else if (act === 'del') removeRow(t.closest('.prow'));
      else if (act === 'random') {
        randomWorkload();
        t.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 500, easing: 'cubic-bezier(.34,1.4,.64,1)' });
      } else if (act === 'presets') {
        menu(t, [{ heading: 'Load a classic workload' }, ...PRESETS.map((p) => ({ label: p.name, desc: p.desc, icon: p.icon, onClick: () => loadPreset(p.key) }))], { width: 340 });
      } else if (act === 'more') {
        menu(t, [
          { label: 'New blank scenario', icon: 'plus', onClick: newScenario },
          { label: 'Sort by arrival time', icon: 'filter', onClick: sortByArrival },
          { sep: true },
          { label: 'Import from JSON…', icon: 'upload', onClick: importDraft },
          { label: 'Export as JSON', icon: 'download', onClick: exportDraft },
          { sep: true },
          { label: 'Clear all processes', icon: 'trash', danger: true, onClick: clearAll },
        ], { align: 'right', width: 240 });
      } else if (act === 'mlfq-add') {
        updateDraft((d) => {
          const q = d.config.mlfq.quanta;
          const lastV = q[q.length - 1];
          const prev = q[q.length - 2] || 2;
          q.splice(q.length - 1, 0, clamp(prev * 2, 1, 20));
          q[q.length - 1] = lastV;
        }, { silent: true });
        play('pop');
        renderOptions();
        emit('draft:edit');
      } else if (act === 'mlfq-remove') {
        updateDraft((d) => {
          const q = d.config.mlfq.quanta;
          if (q.length > 2) q.splice(q.length - 2, 1);
        }, { silent: true });
        play('remove');
        renderOptions();
        emit('draft:edit');
      }
    });

    const sortByArrival = () => {
      updateDraft((d) => d.processes.sort((a, b) => Number(a.arrival) - Number(b.arrival)));
      toast('Processes sorted by arrival time.', { type: 'info', duration: 2000 });
    };

    const clearAll = async () => {
      if (!(await confirmDialog({ title: 'Clear all processes?', text: `This removes all ${plural(state.draft.processes.length, 'process', 'processes')} from the current workload.`, confirm: 'Clear all', danger: true }))) return;
      updateDraft((d) => (d.processes = []));
      play('remove');
    };

    renderAll();
    const off = on('draft', renderAll);
    return () => {
      off();
      stopHold();
    };
  },
};
