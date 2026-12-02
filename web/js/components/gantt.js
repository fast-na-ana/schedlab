// Gantt chart renderer: CPU timeline, per-process lanes or MLFQ queue lanes,
// with tooltips, cross-highlighting and a reveal/playhead for playback.

import { esc, fmt, procVars, texClass, reducedMotion, easeOutCubic } from '../lib/util.js';
import { showTip, hideTip } from '../lib/ui.js';

function niceStep(span, target) {
  const raw = span / Math.max(1, target);
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

/**
 * data: { slices:[{p,s,e,l}], end, procs:[{id, arrival, completion}], colors:[slot], levels? }
 * opts: { mode:'timeline'|'lanes'|'queues', compact, axis:'bounds'|'nice'|false, unit, minUnitPx,
 *         animate, rowLabel, onHover(p|null), tipExtra(slice) }
 */
export class Gantt {
  constructor(host, data, opts = {}) {
    this.host = host;
    this.data = data;
    this.o = { mode: 'timeline', compact: false, axis: 'bounds', unit: '', minUnitPx: 26, animate: true, ...opts };
    this.reveal = null;
    this.hl = null;
    host.classList.add('gantt');
    host.addEventListener('mousemove', (this._move = (e) => this.onMove(e)));
    host.addEventListener('mouseleave', (this._leave = () => this.onLeave()));
    this.ro = new ResizeObserver(() => {
      if (Math.abs(host.clientWidth - this._w) > 1) this.render(false);
    });
    this.ro.observe(host);
    this.render(this.o.animate && !reducedMotion());
  }

  destroy() {
    this.ro.disconnect();
    cancelAnimationFrame(this._raf);
    this.host.removeEventListener('mousemove', this._move);
    this.host.removeEventListener('mouseleave', this._leave);
    hideTip();
  }

  setData(data, animate = false) {
    this.data = data;
    this.render(animate && !reducedMotion());
  }

  setMode(mode) {
    this.o.mode = mode;
    this.render(!reducedMotion() && this.reveal == null);
  }

  fmtT(v) {
    return this.o.unit === 'ms' ? `${fmt(v, v < 10 ? 1 : 0)}` : fmt(v, 2);
  }

  render(animate) {
    const { data, o, host } = this;
    const end = Math.max(data.end || 0, 1e-9);
    const colors = data.colors || [];
    const procs = data.procs || [];
    const laneMode = o.mode === 'lanes' || o.mode === 'queues';
    const labelW = laneMode ? (o.compact ? 46 : 64) : o.rowLabel ? 46 : 0;
    this._w = host.clientWidth;
    const avail = Math.max(60, this._w - labelW - 12);
    let px = avail / end;
    if (o.axis === 'bounds' && px < o.minUnitPx) px = o.minUnitPx;
    this.px = px;
    const plotW = end * px;
    this.plotW = plotW;

    let rows;
    if (o.mode === 'lanes') {
      rows = procs.map((p, i) => ({ label: p.id, slot: colors[i] ?? i, proc: i, slices: data.slices.filter((s) => s.p === i) }));
    } else if (o.mode === 'queues') {
      const levels = data.levels || 1;
      rows = Array.from({ length: levels }, (_, l) => ({ label: `Q${l}`, slices: data.slices.filter((s) => s.p >= 0 && s.l === l) }));
    } else {
      rows = [{ label: o.rowLabel || '', slices: data.slices }];
    }

    const narrowAt = o.compact ? 20 : 26;
    const block = (s, k) => {
      const x = s.s * px;
      const w = Math.max(1, (s.e - s.s) * px);
      const narrow = w < narrowAt ? 'narrow' : '';
      const pos = `left:${x}px;width:${w}px`;
      if (s.p === -1) return `<div class="g-b g-idle ${narrow}" data-k="${k}" style="${pos}">${w > 44 && !o.compact ? '<span>idle</span>' : ''}</div>`;
      if (s.p === -2) return `<div class="g-b g-cs ${narrow}" data-k="${k}" style="${pos}">${w >= 24 ? '<span>CS</span>' : ''}</div>`;
      const slot = colors[s.p] ?? s.p;
      const id = procs[s.p]?.id ?? '?';
      const dur = !o.compact && o.mode !== 'lanes' && w >= 62 ? `<small>${this.fmtT(s.e - s.s)}${o.unit ? ' ' + o.unit : ''}</small>` : '';
      const lv = o.mode === 'timeline' && data.levels && w >= 44 && !o.compact ? `<i class="lv">Q${s.l}</i>` : '';
      return `<div class="g-b ${texClass(slot)} ${narrow}" data-k="${k}" data-p="${s.p}" style="${pos};${procVars(slot)}">${lv}<span>${esc(id)}</span>${dur}</div>`;
    };

    const index = new Map();
    data.slices.forEach((s, k) => index.set(s, k));

    const rowsHTML = rows
      .map((r) => {
        let extra = '';
        if (o.mode === 'lanes') {
          const p = procs[r.proc];
          if (p && p.completion != null) {
            const a = p.arrival * px, c = p.completion * px;
            extra = `<div class="g-wait" data-wait="${r.proc}" style="left:${a}px;width:${Math.max(0, c - a)}px;${procVars(r.slot)}"></div>
              <i class="g-arr" style="left:${a}px"></i>
              <i class="g-done" style="left:${c}px;${procVars(r.slot)}"></i>`;
          }
        }
        return `<div class="g-row">${extra}${r.slices.map((s) => block(s, index.get(s))).join('')}</div>`;
      })
      .join('');

    // gridlines + axis ticks
    let gridHTML = '';
    let axisHTML = '';
    if (o.axis === 'bounds') {
      const step = px >= 12 ? 1 : px >= 3 ? 5 : 10;
      for (let t = step; t < end; t += step) gridHTML += `<i style="left:${t * px}px"></i>`;
      const bounds = [...new Set(data.slices.flatMap((s) => [s.s, s.e]).concat([0, end]))].sort((a, b) => a - b);
      const kept = [];
      for (const t of bounds) {
        const x = t * px;
        if (!kept.length || x - kept.at(-1) * px >= 22) kept.push(t);
        else if (t === end && kept.length > 1) kept[kept.length - 1] = t;
      }
      axisHTML = kept.map((t, i) => `<span class="${i === 0 ? 'first' : t === end ? 'last' : ''}" style="left:${t * px}px">${fmt(t, 2)}</span>`).join('');
    } else if (o.axis === 'nice') {
      const step = niceStep(end, avail / 90);
      const ticks = [];
      for (let t = 0; t <= end + 1e-9; t += step) ticks.push(t);
      for (const t of ticks.slice(1)) gridHTML += `<i style="left:${t * px}px"></i>`;
      axisHTML = ticks
        .map((t, i) => {
          const last = i === ticks.length - 1 && t * px > plotW - 30;
          return `<span class="${i === 0 ? 'first' : last ? 'last' : ''}" style="left:${t * px}px">${fmt(t, step < 1 ? 1 : 0)}${i === ticks.length - 1 && o.unit ? ' ' + o.unit : ''}</span>`;
        })
        .join('');
    }

    const scroller = host.querySelector('.g-scroll');
    const keepScroll = scroller ? scroller.scrollLeft : 0;
    host.classList.toggle('compact', !!o.compact);
    host.classList.toggle('lanes', laneMode);
    host.style.setProperty('--label-w', labelW + 'px');
    host.innerHTML = `
      <div class="g-wrap">
        <div class="g-labels">${laneMode || o.rowLabel ? rows.map((r) => `<div class="g-label">${r.slot != null ? `<i class="dot ${texClass(r.slot)}" style="${procVars(r.slot)}"></i>` : ''}${esc(r.label)}</div>`).join('') : ''}</div>
        <div class="g-scroll">
          <div class="g-plot" style="width:${plotW}px">
            <div class="g-grid">${gridHTML}</div>
            <div class="g-rows">${rowsHTML}</div>
            ${o.axis ? `<div class="g-axis">${axisHTML}</div>` : ''}
            <div class="g-playhead"></div>
          </div>
        </div>
      </div>`;
    this.plot = host.querySelector('.g-plot');
    this.scroller = host.querySelector('.g-scroll');
    this.scroller.style.overflowX = plotW > avail + 1 ? 'auto' : 'hidden';
    this.scroller.scrollLeft = keepScroll;
    if (this.hl != null) this.highlight(this.hl);

    cancelAnimationFrame(this._raf);
    if (this.reveal != null) {
      this.setTime(this.reveal);
    } else if (animate) {
      const t0 = performance.now();
      const dur = Math.min(1100, 500 + plotW * 0.4);
      const step = (now) => {
        const k = Math.min(1, (now - t0) / dur);
        this.plot.style.setProperty('--reveal', `${easeOutCubic(k) * (plotW + 40)}px`);
        if (k < 1) this._raf = requestAnimationFrame(step);
      };
      this.plot.style.setProperty('--reveal', '0px');
      this._raf = requestAnimationFrame(step);
    } else {
      this.plot.style.setProperty('--reveal', `${plotW + 40}px`);
    }
  }

  /** Reveal the chart up to time t (null = everything) and show the playhead. */
  setTime(t, { follow = true } = {}) {
    this.reveal = t;
    cancelAnimationFrame(this._raf);
    if (!this.plot) return;
    if (t == null) {
      this.plot.style.setProperty('--reveal', `${this.plotW + 40}px`);
      this.host.classList.remove('scrub');
      return;
    }
    const x = t * this.px;
    this.plot.style.setProperty('--reveal', `${x}px`);
    this.host.classList.add('scrub');
    if (follow) {
      const sc = this.scroller;
      if (x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - sc.clientWidth * 0.35;
      else if (x < sc.scrollLeft + 20) sc.scrollLeft = Math.max(0, x - 60);
    }
  }

  highlight(p) {
    this.hl = p;
    this.host.querySelectorAll('.g-b').forEach((b) => {
      const mine = b.dataset.p != null && Number(b.dataset.p) === p;
      b.classList.toggle('dim', p != null && !mine);
      b.classList.toggle('hl', p != null && mine && this.o.mode === 'timeline');
    });
  }

  onMove(e) {
    const b = e.target.closest('.g-b, .g-wait');
    if (!b) {
      if (this._tipFor) this.onLeave();
      return;
    }
    const { data, o } = this;
    const unit = o.unit ? ` ${o.unit}` : '';
    let html;
    let p = null;
    if (b.classList.contains('g-wait')) {
      p = Number(b.dataset.wait);
      const pr = data.procs[p];
      html = `<b>${esc(pr.id)}</b> in system<div class="tt-row"><span>Arrived → done</span><span>${this.fmtT(pr.arrival)} → ${this.fmtT(pr.completion)}${unit}</span></div>`;
    } else {
      const s = data.slices[Number(b.dataset.k)];
      if (!s) return;
      const range = `<div class="tt-row"><span>Time</span><span>${this.fmtT(s.s)} → ${this.fmtT(s.e)}${unit}</span></div><div class="tt-row"><span>Duration</span><span>${this.fmtT(s.e - s.s)}${unit}</span></div>`;
      if (s.p === -1) html = `<b>CPU idle</b>${range}`;
      else if (s.p === -2) html = `<b>Context switch</b>${range}<div class="tt-dim">Saving and restoring process state</div>`;
      else {
        p = s.p;
        const slot = data.colors?.[p] ?? p;
        html = `<b><i class="dot ${texClass(slot)}" style="${procVars(slot)}"></i>${esc(data.procs[p]?.id)}</b>${range}${data.levels ? `<div class="tt-row"><span>Queue</span><span>Q${s.l}</span></div>` : ''}${s.overrun ? '<div class="tt-dim">Finishing leftover CPU budget</div>' : ''}${o.tipExtra ? o.tipExtra(s) : ''}`;
      }
    }
    this._tipFor = b;
    showTip(html, e.clientX, e.clientY - 6);
    if (p !== this._hoverP) {
      this._hoverP = p;
      o.onHover?.(p);
    }
  }

  onLeave() {
    this._tipFor = null;
    hideTip();
    if (this._hoverP != null) {
      this._hoverP = null;
      this.o.onHover?.(null);
    }
  }
}

/** Builds Gantt data from a simulation result. */
export function ganttData(res) {
  return {
    slices: res.slices,
    end: res.summary.makespan,
    procs: res.processes,
    colors: res.colors,
    levels: res.algorithm === 'MLFQ' ? res.config.mlfq.quanta.length : 0,
  };
}

export function legendHTML(procs, colors = []) {
  return `<div class="legend">${procs
    .map((p, i) => {
      const slot = colors[i] ?? i;
      return `<span class="legend-item" data-p="${i}"><i class="dot ${texClass(slot)}" style="${procVars(slot)}"></i><b>${esc(p.id)}</b></span>`;
    })
    .join('')}</div>`;
}

/** Workload "fingerprint": one bar per process from arrival to arrival + burst. */
export function workloadHTML(procs, { size = '', colors } = {}) {
  if (!procs?.length) return '';
  const end = Math.max(1, ...procs.map((p) => Number(p.arrival) + Number(p.burst)));
  return `<div class="wl ${size}">${procs
    .map((p, i) => {
      const slot = colors ? colors[i] : p.c ?? i;
      const l = (Number(p.arrival) / end) * 100;
      const w = (Number(p.burst) / end) * 100;
      return `<div class="wl-row"><i class="${texClass(slot)}" style="left:${l}%;width:${Math.max(1.5, w)}%;${procVars(slot)}"></i></div>`;
    })
    .join('')}</div>`;
}
