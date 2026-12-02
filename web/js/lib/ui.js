// UI primitives: toasts, modals, menus, tooltips, segmented controls, count-up numbers.

import { icon } from './icons.js';
import { play } from './sound.js';
import { $, esc, clamp, reducedMotion, easeOutCubic, fmt } from './util.js';

/* ───────────── toasts ───────────── */

const TOAST_ICONS = { success: 'check', error: 'alert', info: 'info', warn: 'alert' };

export function toast(message, { type = 'success', title = '', action = null, duration = 4200, sound = true } = {}) {
  const host = $('#toasts');
  while (host.children.length >= 4) host.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `
    <span class="toast-icon">${icon(TOAST_ICONS[type] || 'info')}</span>
    <div class="toast-body">${title ? `<div class="toast-title">${esc(title)}</div>` : ''}<div class="${title ? 'toast-msg' : ''}">${esc(message)}</div></div>
    ${action ? `<button class="toast-action">${esc(action.label)}</button>` : ''}
    <button class="toast-close" aria-label="Dismiss">${icon('x')}</button>
    <div class="toast-progress" style="animation-duration:${duration}ms"></div>`;
  host.append(el);
  if (sound) play(type === 'error' ? 'error' : type === 'warn' ? 'warn' : type === 'success' ? 'success' : 'soft');

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  };
  el.querySelector('.toast-close').onclick = close;
  if (action) {
    el.querySelector('.toast-action').onclick = () => {
      action.fn();
      close();
    };
  }
  el.querySelector('.toast-progress').addEventListener('animationend', close);
  return close;
}

/* ───────────── modal ───────────── */

let openModals = 0;
export const modalOpen = () => openModals > 0;

/**
 * Opens a modal. `render(el, close)` may wire up the body; resolves with whatever is passed to close().
 */
export function modal({ title = '', text = '', iconName = '', danger = false, body = '', actions = [], size = '', layerClass = '', onMount = null, bare = false }) {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = `modal-layer ${layerClass}`;
    layer.innerHTML = bare
      ? `<div class="modal ${size}" role="dialog" aria-modal="true">${body}</div>`
      : `<div class="modal ${size}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="modal-head">
            ${iconName ? `<div class="m-icon ${danger ? 'danger' : ''}">${icon(iconName)}</div>` : ''}
            <div><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}</div>
          </div>
          ${body ? `<div class="modal-body">${body}</div>` : ''}
          ${actions.length ? `<div class="modal-foot">${actions
            .map((a, i) => `<button class="btn ${a.kind || ''}" data-i="${i}">${esc(a.label)}</button>`)
            .join('')}</div>` : ''}
        </div>`;
    document.body.append(layer);
    openModals++;
    const prevFocus = document.activeElement;

    let done = false;
    const close = (value = null) => {
      if (done) return;
      done = true;
      openModals--;
      document.removeEventListener('keydown', onKey, true);
      layer.classList.add('out');
      setTimeout(() => layer.remove(), 190);
      prevFocus?.focus?.({ preventScroll: true });
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    layer.addEventListener('mousedown', (e) => {
      if (e.target === layer) close(null);
    });
    layer.querySelectorAll('.modal-foot .btn').forEach((b) => {
      b.addEventListener('click', () => {
        const a = actions[+b.dataset.i];
        if (a.onClick) {
          const r = a.onClick(layer, close);
          if (r === false) return;
        } else {
          close(a.value);
        }
      });
    });
    onMount?.(layer, close);
    requestAnimationFrame(() => {
      const f = layer.querySelector('[autofocus], input, textarea, .btn-primary, .btn-danger, .btn');
      f?.focus({ preventScroll: true });
    });
  });
}

export async function confirmDialog({ title, text, confirm = 'Confirm', danger = false, iconName = danger ? 'trash' : 'info' }) {
  const r = await modal({
    title, text, iconName, danger,
    actions: [
      { label: 'Cancel', kind: 'btn-ghost', value: false },
      { label: confirm, kind: danger ? 'btn-danger' : 'btn-primary', value: true },
    ],
  });
  return r === true;
}

/** Simple form dialog. fields: [{name, label, value, placeholder, type:'text'|'textarea', maxlength, required}] */
export function formDialog({ title, text = '', iconName = 'edit', fields, confirm = 'Save' }) {
  const body = fields
    .map((f) => `
      <div class="field">
        <label for="fd-${f.name}">${esc(f.label)}</label>
        ${f.type === 'textarea'
          ? `<textarea class="textarea" id="fd-${f.name}" name="${f.name}" maxlength="${f.maxlength || 280}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`
          : `<input class="input" id="fd-${f.name}" name="${f.name}" maxlength="${f.maxlength || 60}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off">`}
      </div>`)
    .join('');
  const collect = (layer) => {
    const out = {};
    for (const f of fields) out[f.name] = layer.querySelector(`[name="${f.name}"]`).value.trim();
    return out;
  };
  const submit = (layer, close) => {
    const v = collect(layer);
    const missing = fields.find((f) => f.required && !v[f.name]);
    if (missing) {
      const input = layer.querySelector(`[name="${missing.name}"]`);
      input.classList.add('invalid');
      input.closest('.field').classList.add('shake');
      setTimeout(() => input.closest('.field').classList.remove('shake'), 450);
      input.focus();
      play('error');
      return false;
    }
    close(v);
    return false;
  };
  return modal({
    title, text, iconName, body,
    actions: [
      { label: 'Cancel', kind: 'btn-ghost', value: null },
      { label: confirm, kind: 'btn-primary', onClick: submit },
    ],
    onMount(layer, close) {
      const first = layer.querySelector('input, textarea');
      first?.select();
      layer.querySelectorAll('input').forEach((i) => {
        i.addEventListener('input', () => i.classList.remove('invalid'));
        i.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit(layer, close);
          }
        });
      });
    },
  });
}

/* ───────────── dropdown menu ───────────── */

let activeMenu = null;

/** items: [{label, desc, icon, kbd, danger, onClick} | {sep:true} | {heading:'...'}] */
export function menu(anchor, items, { align = 'left', width } = {}) {
  closeMenu();
  const el = document.createElement('div');
  el.className = 'menu';
  el.setAttribute('role', 'menu');
  if (width) el.style.width = width + 'px';
  el.innerHTML = items
    .map((it, i) => {
      if (it.sep) return '<div class="menu-sep"></div>';
      if (it.heading) return `<div class="menu-label">${esc(it.heading)}</div>`;
      return `<button class="menu-item ${it.danger ? 'danger' : ''}" role="menuitem" data-i="${i}">
        ${it.icon ? icon(it.icon) : ''}
        <span class="mi-body">${esc(it.label)}${it.desc ? `<span class="mi-desc">${esc(it.desc)}</span>` : ''}</span>
        ${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}
      </button>`;
    })
    .join('');
  document.body.append(el);

  const r = anchor.getBoundingClientRect();
  const mw = el.offsetWidth, mh = el.offsetHeight;
  let left = align === 'right' ? r.right - mw : r.left;
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  left = clamp(left, 8, innerWidth - mw - 8);
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  if (align === 'right') el.style.transformOrigin = 'top right';

  const buttons = [...el.querySelectorAll('.menu-item')];
  let focus = -1;
  const setFocus = (i) => {
    buttons.forEach((b) => b.classList.remove('focus'));
    focus = (i + buttons.length) % buttons.length;
    buttons[focus]?.classList.add('focus');
    buttons[focus]?.focus({ preventScroll: true });
  };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.menu-item');
    if (!b) return;
    const it = items[+b.dataset.i];
    closeMenu();
    play('tap');
    it.onClick?.();
  });
  const onDoc = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) closeMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); anchor.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setFocus(focus + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setFocus(focus - 1); }
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
  });
  activeMenu = {
    el,
    cleanup() {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
    },
  };
  play('soft');
}

export function closeMenu() {
  if (!activeMenu) return;
  const { el, cleanup } = activeMenu;
  activeMenu = null;
  cleanup();
  el.classList.add('out');
  setTimeout(() => el.remove(), 120);
}

/* ───────────── tooltip ───────────── */

let tipTimer = null;
let tipFor = null;

export function showTip(htmlContent, x, y) {
  const tip = $('#tooltip');
  tip.innerHTML = htmlContent;
  tip.classList.add('show');
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x - w / 2;
  let top = y - h - 12;
  if (top < 8) top = y + 18;
  left = clamp(left, 8, innerWidth - w - 8);
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

export function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  $('#tooltip')?.classList.remove('show');
}

/** Any element with data-tip="text" gets a tooltip. */
export function initTooltips() {
  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t || t === tipFor) return;
    clearTimeout(tipTimer);
    tipFor = t;
    tipTimer = setTimeout(() => {
      if (!document.contains(t)) return;
      const r = t.getBoundingClientRect();
      showTip(esc(t.dataset.tip), r.left + r.width / 2, r.top);
    }, 380);
  });
  document.addEventListener('mouseout', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener('mousedown', hideTip);
  addEventListener('scroll', hideTip, true);
}

/* ───────────── segmented control ───────────── */

/** Returns markup for a segmented control; call wireSeg(el) after inserting. */
export function segHTML(options, value, { name = '', block = false, cls = '' } = {}) {
  return `<div class="seg ${block ? 'block' : ''} ${cls}" role="group" data-seg="${esc(name)}">
    <span class="seg-thumb"></span>
    ${options
      .map((o) => `<button type="button" data-value="${esc(o.value)}" aria-pressed="${String(o.value) === String(value)}" ${o.tip ? `data-tip="${esc(o.tip)}"` : ''}>${o.icon ? icon(o.icon) : ''}${esc(o.label)}</button>`)
      .join('')}
  </div>`;
}

export function placeThumb(seg, animate = true) {
  const thumb = seg.querySelector('.seg-thumb');
  const active = seg.querySelector('button[aria-pressed="true"]');
  if (!thumb) return;
  if (!active) { thumb.style.opacity = '0'; return; }
  if (!animate) thumb.style.transition = 'none';
  thumb.style.opacity = '1';
  thumb.style.width = active.offsetWidth + 'px';
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
  thumb.style.top = active.offsetTop + 'px';
  thumb.style.height = active.offsetHeight + 'px';
  if (!animate) {
    thumb.offsetWidth; // flush
    thumb.style.transition = '';
  }
}

/** Wires every .seg in root: onChange(name, value). Re-run safe. */
export function wireSegs(root, onChange) {
  root.querySelectorAll('.seg').forEach((seg) => {
    requestAnimationFrame(() => placeThumb(seg, false));
    if (seg._wired) return;
    seg._wired = true;
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-value]');
      if (!b || b.getAttribute('aria-pressed') === 'true') return;
      seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      placeThumb(seg);
      play('select');
      onChange?.(seg.dataset.seg, b.dataset.value);
    });
  });
}

export function setSeg(seg, value) {
  seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.value === String(value))));
  placeThumb(seg);
}

/* ───────────── animated numbers ───────────── */

export function countUp(el, to, { digits = 2, duration = 900, suffix = '' } = {}) {
  if (!el) return;
  const from = parseFloat(el.dataset.v ?? '0') || 0;
  el.dataset.v = String(to);
  if (!Number.isFinite(to)) { el.textContent = '—'; return; }
  if (reducedMotion() || from === to) {
    el.textContent = fmt(to, digits) + suffix;
    return;
  }
  const t0 = performance.now();
  cancelAnimationFrame(el._raf);
  const step = (now) => {
    const k = Math.min(1, (now - t0) / duration);
    el.textContent = fmt(from + (to - from) * easeOutCubic(k), digits) + suffix;
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

/* ───────────── range slider helper ───────────── */

export function rangeHTML({ name, label, value, min, max, step = 1, desc = '', format = (v) => v, scale = null, icon: ic = '' }) {
  const pct = ((value - min) / (max - min)) * 100;
  return `<div class="opt range" data-range="${name}">
    <div class="opt-head"><span class="label">${ic ? icon(ic) : ''}${esc(label)}</span><span class="range-val" data-val>${esc(format(value))}</span></div>
    <input type="range" name="${name}" min="${min}" max="${max}" step="${step}" value="${value}" style="--pct:${pct}%" aria-label="${esc(label)}">
    ${scale ? `<div class="range-scale"><span>${esc(scale[0])}</span><span>${esc(scale[1])}</span></div>` : ''}
    ${desc ? `<div class="opt-desc">${desc}</div>` : ''}
  </div>`;
}

/** Wires every range slider in root: onInput(name, number). formatters: {name: fn} */
export function wireRanges(root, onInput, formatters = {}) {
  root.querySelectorAll('[data-range] input[type=range]').forEach((input) => {
    if (input._wired) return;
    input._wired = true;
    const wrap = input.closest('[data-range]');
    const val = wrap.querySelector('[data-val]');
    let last = input.value;
    input.addEventListener('input', () => {
      const v = Number(input.value);
      input.style.setProperty('--pct', ((v - input.min) / (input.max - input.min)) * 100 + '%');
      val.textContent = (formatters[input.name] || ((x) => x))(v);
      if (input.value !== last) {
        last = input.value;
        val.classList.remove('bump');
        void val.offsetWidth;
        val.classList.add('bump');
        play('type');
      }
      onInput(input.name, v);
    });
  });
}

/* ───────────── FLIP list animation ───────────── */

/**
 * Re-renders a keyed list with FLIP animations. `items` = [{key, html}].
 * Existing nodes move smoothly, new nodes pop in, removed nodes float away.
 */
export function flipList(container, items, { itemClass = 'qchip', emptyHTML = '' } = {}) {
  const old = new Map();
  container.querySelectorAll(`:scope > [data-key]`).forEach((n) => old.set(n.dataset.key, { node: n, rect: n.getBoundingClientRect() }));
  const cRect = container.getBoundingClientRect();
  const nextKeys = new Set(items.map((i) => String(i.key)));

  // ghosts for removed items
  for (const [key, { node, rect }] of old) {
    if (nextKeys.has(key)) continue;
    const ghost = node.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.classList.remove('enter');
    ghost.removeAttribute('data-key');
    ghost.style.left = rect.left - cRect.left + 'px';
    ghost.style.top = rect.top - cRect.top + 'px';
    node.remove();
    container.append(ghost);
    setTimeout(() => ghost.remove(), 320);
  }

  container.querySelector(':scope > .queue-empty')?.remove();
  let prev = null;
  for (const it of items) {
    const key = String(it.key);
    let node = old.get(key)?.node;
    if (node && document.contains(node)) {
      if (node._html !== it.html) {
        node.innerHTML = it.html;
        node._html = it.html;
      }
      node.className = `${itemClass} ${it.cls || ''}`;
    } else {
      node = document.createElement('div');
      node.dataset.key = key;
      node.className = `${itemClass} ${it.cls || ''} enter`;
      node.innerHTML = it.html;
      node._html = it.html;
      if (it.style) node.style.cssText = it.style;
    }
    if (it.style) node.style.cssText = it.style;
    const ref = prev ? prev.nextSibling : container.firstChild;
    if (node !== ref) container.insertBefore(node, ref);
    prev = node;
  }
  if (!items.length && emptyHTML) container.insertAdjacentHTML('afterbegin', emptyHTML);

  if (reducedMotion()) return;
  for (const it of items) {
    const o = old.get(String(it.key));
    if (!o) continue;
    const r = o.node.getBoundingClientRect();
    const dx = o.rect.left - r.left, dy = o.rect.top - r.top;
    if (!dx && !dy) continue;
    o.node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: 420,
      easing: 'cubic-bezier(.16,1,.3,1)',
    });
  }
}
