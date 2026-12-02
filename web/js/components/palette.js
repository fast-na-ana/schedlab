// ⌘K command palette.

import { icon } from '../lib/icons.js';
import { modal } from '../lib/ui.js';
import { esc } from '../lib/util.js';
import { play } from '../lib/sound.js';

let open = false;

/** commands: [{group, label, icon, hint, keywords, run}] */
export async function openPalette(commands) {
  if (open) return;
  open = true;
  play('soft');
  let query = '';
  let active = 0;
  let filtered = commands;

  const score = (c, q) => {
    const hay = `${c.label} ${c.keywords || ''} ${c.group}`.toLowerCase();
    if (!q) return 1;
    if (c.label.toLowerCase().startsWith(q)) return 3;
    if (hay.includes(q)) return 2;
    // loose subsequence match on the label only (descriptions are too long for this)
    let i = 0;
    for (const ch of c.label.toLowerCase()) if (ch === q[i]) i++;
    return i === q.length ? 1 : 0;
  };

  const result = await modal({
    bare: true,
    layerClass: 'cmdk-layer',
    size: 'cmdk',
    body: `
      <div class="cmdk-input">${icon('search')}<input placeholder="Type a command or search…" aria-label="Command" autocomplete="off" spellcheck="false"><kbd>esc</kbd></div>
      <div class="cmdk-list" role="listbox"></div>
      <div class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> run</span><span><kbd>esc</kbd> close</span></div>`,
    onMount(layer, close) {
      const input = layer.querySelector('input');
      const list = layer.querySelector('.cmdk-list');
      const render = () => {
        const q = query.trim().toLowerCase();
        filtered = commands
          .map((c, i) => ({ c, s: score(c, q), i }))
          .filter((x) => x.s > 0)
          .sort((a, b) => (q ? b.s - a.s : 0) || a.i - b.i)
          .map((x) => x.c);
        active = Math.min(active, Math.max(0, filtered.length - 1));
        if (!filtered.length) {
          list.innerHTML = `<div class="cmdk-empty">No commands match “${esc(query)}”</div>`;
          return;
        }
        let html = '';
        let group = null;
        filtered.forEach((c, i) => {
          if (!q && c.group !== group) {
            group = c.group;
            html += `<div class="cmdk-group">${esc(group)}</div>`;
          }
          html += `<div class="cmdk-item ${i === active ? 'active' : ''}" role="option" data-i="${i}">${icon(c.icon || 'arrow-right')}<span>${esc(c.label)}</span>${c.hint ? `<span class="ck-hint">${esc(c.hint)}</span>` : ''}</div>`;
        });
        list.innerHTML = html;
        list.querySelector('.cmdk-item.active')?.scrollIntoView({ block: 'nearest' });
      };
      input.addEventListener('input', () => {
        query = input.value;
        active = 0;
        render();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % Math.max(1, filtered.length); render(); play('type'); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + filtered.length) % Math.max(1, filtered.length); render(); play('type'); }
        else if (e.key === 'Enter') { e.preventDefault(); if (filtered[active]) close(filtered[active]); }
      });
      list.addEventListener('mousemove', (e) => {
        const it = e.target.closest('.cmdk-item');
        if (it && +it.dataset.i !== active) {
          active = +it.dataset.i;
          list.querySelectorAll('.cmdk-item').forEach((n) => n.classList.toggle('active', +n.dataset.i === active));
        }
      });
      list.addEventListener('click', (e) => {
        const it = e.target.closest('.cmdk-item');
        if (it) close(filtered[+it.dataset.i]);
      });
      render();
      setTimeout(() => input.focus(), 10);
    },
  });
  open = false;
  if (result) {
    play('tap');
    result.run();
  }
}
