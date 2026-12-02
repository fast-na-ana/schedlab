// SchedLab front-end entry: boot, app shell, hash router, global shortcuts.

import { api, setUnauthorizedHandler } from './lib/api.js';
import { icon, logo } from './lib/icons.js';
import { play, soundOn, setSound } from './lib/sound.js';
import { toast, menu, modal, formDialog, initTooltips, modalOpen, closeMenu, hideTip } from './lib/ui.js';
import { $, esc, sleep, local, initials, modKey, reducedMotion, plural } from './lib/util.js';
import { state, on, loadDraft, isDirty, emit, loadScenarios } from './state.js';
import { ALGO, configSummary } from './data/algorithms.js';
import { PRESETS } from './data/presets.js';
import { runSimulation, saveFlow, renameFlow, loadPreset, newScenario, randomWorkload, exportDraft, importDraft, go, setAlgorithm } from './actions.js';
import { openPalette } from './components/palette.js';
import { STATIC } from './env.js';
import { mountLogin } from './pages/login.js';
import dashboard from './pages/dashboard.js';
import simulator from './pages/simulator.js';
import results from './pages/results.js';
import playback from './pages/playback.js';
import compare from './pages/compare.js';
import real from './pages/real.js';
import scenarios from './pages/scenarios.js';

const ROUTES = {
  '/': dashboard,
  '/simulate': simulator,
  '/results': results,
  '/gantt': playback,
  '/compare': compare,
  '/real': real,
  '/scenarios': scenarios,
};

const app = $('#app');
let current = { path: null, cleanup: null, token: 0 };
let shellMounted = false;

/* ───────────── theme ───────────── */

const theme = () => document.documentElement.dataset.theme;

function toggleTheme(e) {
  const next = theme() === 'dark' ? 'light' : 'dark';
  const apply = () => {
    document.documentElement.dataset.theme = next;
    local.set('sl.theme', next);
    syncToggles();
  };
  play(next === 'light' ? 'toggleOn' : 'toggleOff');
  if (!document.startViewTransition || reducedMotion()) return apply();
  const x = e?.clientX ?? innerWidth - 40;
  const y = e?.clientY ?? 40;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const vt = document.startViewTransition(apply);
  vt.finished.catch(() => {});
  vt.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 560, easing: 'cubic-bezier(.65,0,.35,1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
}

function toggleSound() {
  const next = !soundOn();
  if (!next) play('toggleOff');
  setSound(next);
  syncToggles();
  toast(next ? 'Sound effects on' : 'Sound effects muted', { type: 'info', duration: 1800, sound: false });
}

function syncToggles() {
  document.querySelectorAll('[data-act="theme"]').forEach((b) => {
    const dark = theme() === 'dark';
    b.innerHTML = `${icon(dark ? 'moon' : 'sun')}${b.dataset.compact ? '' : `<span>${dark ? 'Dark' : 'Light'}</span>`}`;
  });
  document.querySelectorAll('[data-act="sound"]').forEach((b) => {
    b.innerHTML = `${icon(soundOn() ? 'volume' : 'mute')}${b.dataset.compact ? '' : `<span>${soundOn() ? 'Sound' : 'Muted'}</span>`}`;
  });
}

/* ───────────── shell ───────────── */

const NAV = [
  { path: '/', label: 'Dashboard', icon: 'dashboard' },
  { heading: 'Simulate' },
  { path: '/simulate', label: 'Process input', icon: 'sliders' },
  { path: '/results', label: 'Results', icon: 'results' },
  { path: '/gantt', label: 'Gantt playback', icon: 'gantt' },
  { path: '/compare', label: 'Compare', icon: 'compare' },
  { heading: 'Advanced' },
  { path: '/real', label: 'Real processes', icon: 'terminal' },
  { heading: 'Library' },
  { path: '/scenarios', label: 'Saved scenarios', icon: 'folder', badge: true },
];

function mountShell() {
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar" aria-label="Main navigation">
        ${logo()}
        ${STATIC ? `<a class="static-pill" href="https://github.com/fast-na-ana/schedlab" target="_blank" rel="noopener" data-tip="This GitHub Pages build runs entirely in your browser: the engine is a JavaScript port of the C++ one, and accounts and scenarios are stored locally. Run the C++ server for real-process mode.">${icon('info')}<span>Static demo · runs in your browser</span></a>` : ''}
        <button class="side-search" data-act="cmdk">${icon('search')}<span>Search or jump to…</span><kbd>${modKey === '⌘' ? '⌘' : 'Ctrl'} K</kbd></button>
        <nav class="nav">
          <div class="nav-indicator"></div>
          ${NAV.map((n) => (n.heading
            ? `<div class="nav-label">${n.heading}</div>`
            : `<a class="nav-item" href="#${n.path}" data-route="${n.path}">${icon(n.icon)}<span>${n.label}</span>${n.badge ? '<span class="nav-badge" id="scn-count"></span>' : ''}</a>`)).join('')}
        </nav>
        <div class="side-foot">
          <div class="side-toggles">
            <button class="btn btn-sm btn-ghost" data-act="theme" data-tip="Switch theme"></button>
            <button class="btn btn-sm btn-ghost" data-act="sound" data-tip="Toggle sound effects"></button>
            <button class="btn btn-sm btn-ghost btn-icon" data-act="keys" data-tip="Keyboard shortcuts (?)">${icon('keyboard')}</button>
          </div>
          <button class="user-card" data-act="user" aria-label="Account menu"></button>
        </div>
      </aside>
      <div class="scrim" data-act="close-nav"></div>
      <div class="main">
        <header class="topbar">
          <button class="btn btn-ghost btn-icon menu-btn" data-act="open-nav" aria-label="Open navigation">${icon('menu')}</button>
          <div class="top-title"><div class="crumb"></div><h1></h1></div>
          <div class="top-actions"></div>
        </header>
        <main class="view" id="view"></main>
      </div>
    </div>`;
  shellMounted = true;
  syncToggles();
  renderUser();
  loadScenarios().then(() => updateNav(current.path)).catch(() => {});

  const shell = $('.shell');
  shell.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) {
      if (e.target.closest('.nav-item')) shell.classList.remove('nav-open');
      return;
    }
    const act = t.dataset.act;
    if (act === 'theme') toggleTheme(e);
    else if (act === 'sound') toggleSound();
    else if (act === 'keys') showShortcuts();
    else if (act === 'cmdk') palette();
    else if (act === 'user') userMenu(t);
    else if (act === 'open-nav') { shell.classList.add('nav-open'); play('soft'); }
    else if (act === 'close-nav') shell.classList.remove('nav-open');
    else if (act === 'run') runSimulation();
    else if (act === 'save') saveFlow();
    else if (act === 'rename') renameFlow();
  });

  let scrolled = false;
  addEventListener('scroll', () => {
    const s = scrollY > 4;
    if (s !== scrolled) {
      scrolled = s;
      $('.topbar')?.classList.toggle('scrolled', s);
    }
  }, { passive: true });
  addEventListener('resize', () => positionIndicator(false));
}

function renderUser() {
  const u = state.user;
  const card = $('.user-card');
  if (!card || !u) return;
  card.innerHTML = `<span class="avatar">${esc(initials(u.name))}</span>
    <span class="user-meta"><b>${esc(u.name)}</b><span>${esc(u.demo ? 'Demo account' : u.email)}</span></span>
    ${icon('chev-down')}`;
}

function userMenu(anchor) {
  const u = state.user;
  menu(anchor, [
    { heading: u.email },
    ...(u.demo ? [] : [{ label: 'Edit display name', icon: 'edit', onClick: editName }]),
    { label: 'Command palette', icon: 'command', kbd: `${modKey}K`, onClick: palette },
    { label: 'Keyboard shortcuts', icon: 'keyboard', kbd: '?', onClick: showShortcuts },
    { sep: true },
    { label: 'Sign out', icon: 'logout', danger: true, onClick: logout },
  ], { width: 240 });
}

async function editName() {
  const r = await formDialog({ title: 'Display name', iconName: 'user', fields: [{ name: 'name', label: 'Name', value: state.user.name, required: true, maxlength: 40 }] });
  if (!r) return;
  try {
    const res = await api('/api/me', { method: 'PATCH', body: { name: r.name } });
    state.user = res.user;
    renderUser();
    toast(`You’re now ${res.user.name}.`, { title: 'Name updated' });
  } catch (e) {
    toast(e.message, { type: 'error' });
  }
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
  state.user = null;
  play('whoosh');
  location.hash = '#/login';
}

function positionIndicator(animate = true) {
  const ind = $('.nav-indicator');
  const active = $('.nav-item.active');
  if (!ind) return;
  if (!active) { ind.style.opacity = '0'; return; }
  if (!animate) ind.style.transition = 'none';
  ind.style.opacity = '1';
  ind.style.transform = `translateY(${active.offsetTop}px)`;
  if (!animate) {
    ind.offsetWidth;
    ind.style.transition = '';
  }
}

function updateNav(path) {
  document.querySelectorAll('.nav-item').forEach((a) => {
    const on = a.dataset.route === path;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  positionIndicator(current.path != null);
  const count = state.scenarios?.length;
  const badge = $('#scn-count');
  if (badge) badge.textContent = count ? String(count) : '';
}

function setTopbar(page) {
  $('.top-title .crumb').innerHTML = esc(page.crumb || 'SchedLab');
  $('.top-title h1').textContent = page.title;
  renderTopActions(page);
}

function renderTopActions(page = ROUTES[current.path]) {
  const host = $('.top-actions');
  if (!host || !page) return;
  if (!page.workload) {
    host.innerHTML = `<button class="btn btn-ghost hide-sm" data-act="cmdk">${icon('command')}<span class="lbl">Commands</span></button>
      <a class="btn btn-primary" href="#/simulate">${icon('plus')}<span class="lbl">New simulation</span></a>`;
    return;
  }
  const d = state.draft;
  const dirty = isDirty();
  host.innerHTML = `
    <button class="scn-chip" data-act="rename" data-tip="Rename or describe this scenario">
      ${dirty ? '<span class="unsaved-dot" aria-label="Unsaved changes"></span>' : icon('folder')}
      <span class="name">${esc(d.name)}</span>
      <span class="meta">${plural(d.processes.length, 'process', 'processes')} · ${esc(ALGO[d.config.algorithm]?.short || '')}</span>
    </button>
    <button class="btn hide-sm" data-act="save" data-tip="${modKey}+S">${icon('save')}<span class="lbl">${d.id ? (dirty ? 'Save' : 'Saved') : 'Save'}</span></button>
    ${page.hideRun ? '' : `<button class="btn btn-primary" data-act="run">${icon('zap')}<span class="lbl">Run</span><span class="kbd-hint hide-sm"><kbd>${modKey === '⌘' ? '⌘' : 'Ctrl'}</kbd><kbd>↵</kbd></span></button>`}`;
}

on('draft', () => renderTopActions());
on('draft:edit', () => renderTopActions());
on('scenarios', () => updateNav(current.path));

/* ───────────── router ───────────── */

async function route() {
  const path = (location.hash.slice(1) || '/').split('?')[0];
  hideTip();
  closeMenu();

  if (!state.user) {
    if (path !== '/login') return location.replace('#/login');
    return showLogin();
  }
  if (path === '/login') return location.replace('#/');

  const page = ROUTES[path];
  if (!page) return location.replace('#/');
  if (!shellMounted) {
    try { current.cleanup?.(); } catch { /* ignore */ } // e.g. the login hero animation
    current = { path: null, cleanup: null, token: current.token };
    mountShell();
  }
  $('.shell')?.classList.remove('nav-open');

  const token = ++current.token;
  const view = $('#view');
  if (current.cleanup || view.firstChild) {
    if (current.path !== null && !reducedMotion()) {
      view.classList.add('leaving');
      await sleep(130);
      if (token !== current.token) return;
    }
    try { current.cleanup?.(); } catch (e) { console.error(e); }
  }
  view.classList.remove('leaving');
  view.innerHTML = '';
  scrollTo({ top: 0 });
  const firstPaint = current.path === null;
  current.path = path;
  current.cleanup = null;
  setTopbar(page);
  updateNav(path);
  document.title = `${page.title} · SchedLab`;
  if (!firstPaint) play('nav');

  const root = document.createElement('div');
  root.className = `page ${page.cls || ''}`;
  view.append(root);
  try {
    const cleanup = await page.mount(root, { isCurrent: () => token === current.token });
    if (token !== current.token) cleanup?.();
    else current.cleanup = cleanup || null;
  } catch (e) {
    console.error(e);
    root.innerHTML = `<div class="card empty">${icon('alert', 'empty-art')}<h2>Something went wrong</h2><p>${esc(e.message)}</p><div class="actions"><button class="btn" onclick="location.reload()">Reload</button></div></div>`;
  }
  [...root.children].forEach((c, i) => c.style.setProperty('--i', i));
}

function showLogin() {
  try { current.cleanup?.(); } catch { /* ignore */ }
  shellMounted = false;
  current = { path: null, cleanup: null, token: current.token + 1 };
  document.title = 'Sign in · SchedLab';
  current.cleanup = mountLogin(app, {
    onAuthed(user) {
      state.user = user;
      loadDraft();
      location.hash = '#/';
    },
    toggleTheme,
    toggleSound,
    syncToggles,
  });
}

setUnauthorizedHandler(() => {
  if (!state.user) return;
  state.user = null;
  toast('Your session ended. Please sign in again.', { type: 'warn' });
  location.hash = '#/login';
});

/* ───────────── command palette & shortcuts ───────────── */

function palette() {
  const nav = NAV.filter((n) => n.path).map((n) => ({ group: 'Go to', label: n.label, icon: n.icon, run: () => go(n.path), keywords: 'page open navigate' }));
  const algos = Object.values(ALGO).map((a) => ({
    group: 'Algorithm', label: `Use ${a.name}`, icon: 'cpu', hint: a.code, keywords: `${a.key} ${a.short} scheduler`,
    run: () => { setAlgorithm(a.key); toast(`${a.name} selected`, { type: 'info', duration: 2000 }); },
  }));
  const presets = PRESETS.map((p) => ({ group: 'Load workload', label: p.name, icon: p.icon, keywords: 'preset example ' + p.desc, run: () => loadPreset(p.key, { navigate: true }) }));
  openPalette([
    { group: 'Actions', label: 'Run simulation', icon: 'zap', hint: `${modKey}↵`, keywords: 'execute start', run: () => runSimulation() },
    { group: 'Actions', label: 'Compare all algorithms', icon: 'compare', run: () => go('/compare') },
    { group: 'Actions', label: 'Watch Gantt playback', icon: 'play', keywords: 'animate', run: () => go('/gantt') },
    { group: 'Actions', label: 'Save scenario', icon: 'save', hint: `${modKey}S`, run: saveFlow },
    { group: 'Actions', label: 'New blank scenario', icon: 'plus', run: newScenario },
    { group: 'Actions', label: 'Random workload', icon: 'dice', keywords: 'shuffle generate', run: () => { randomWorkload(); go('/simulate'); } },
    { group: 'Actions', label: 'Import workload (JSON)', icon: 'upload', run: importDraft },
    { group: 'Actions', label: 'Export workload (JSON)', icon: 'download', run: exportDraft },
    ...nav, ...algos, ...presets,
    { group: 'Preferences', label: theme() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', icon: theme() === 'dark' ? 'sun' : 'moon', run: () => toggleTheme() },
    { group: 'Preferences', label: soundOn() ? 'Mute sound effects' : 'Turn sound effects on', icon: soundOn() ? 'mute' : 'volume', run: toggleSound },
    { group: 'Preferences', label: 'Keyboard shortcuts', icon: 'keyboard', run: showShortcuts },
    { group: 'Account', label: 'Sign out', icon: 'logout', run: logout },
  ]);
}

function showShortcuts() {
  const row = (keys, label) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border)"><span>${label}</span><span style="display:flex;gap:4px">${keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span></div>`;
  const m = modKey === '⌘' ? '⌘' : 'Ctrl';
  modal({
    title: 'Keyboard shortcuts', iconName: 'keyboard', size: '',
    body: `<div>
      ${row([m, 'K'], 'Command palette')}
      ${row([m, '↵'], 'Run simulation')}
      ${row([m, 'S'], 'Save scenario')}
      ${row(['Enter'], 'Next row / add process (process table)')}
      ${row(['Space'], 'Play / pause (Gantt playback)')}
      ${row(['←', '→'], 'Step one time unit (Gantt playback)')}
      ${row(['Home', 'End'], 'Jump to start / end (Gantt playback)')}
      ${row(['?'], 'This help')}
    </div>`,
    actions: [{ label: 'Got it', kind: 'btn-primary', value: true }],
  });
}

const typing = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

document.addEventListener('keydown', (e) => {
  if (!state.user || !shellMounted) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!modalOpen()) palette();
  } else if (mod && e.key === 'Enter') {
    if (modalOpen()) return;
    e.preventDefault();
    runSimulation();
  } else if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (!modalOpen()) saveFlow();
  } else if (e.key === '?' && !typing(e.target) && !modalOpen()) {
    e.preventDefault();
    showShortcuts();
  }
});

// Every button click gets a subtle tick (pages can opt out with data-silent).
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button, a.btn, .nav-item');
  if (b && !b.closest('[data-silent]') && !b.matches('[data-silent], .seg button, [data-step], .menu-item')) play('tap');
});

/* ───────────── boot ───────────── */

async function boot() {
  initTooltips();
  try {
    const r = await api('/api/me');
    if (r.user) {
      state.user = r.user;
      loadDraft();
    }
  } catch { /* server unreachable — the login screen will report errors */ }
  addEventListener('hashchange', route);
  await route();
  const splash = $('.splash');
  splash?.classList.add('gone');
  setTimeout(() => splash?.remove(), 400);
}

boot();

export { emit };
