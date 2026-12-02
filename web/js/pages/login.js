// Login / sign-up screen with a live Round Robin demo in the hero.

import { api } from '../lib/api.js';
import { icon, logo } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { segHTML, wireSegs, flipList } from '../lib/ui.js';
import { esc, procVars, reducedMotion } from '../lib/util.js';
import { Gantt } from '../components/gantt.js';
import { STATIC } from '../env.js';

// Round Robin (q = 2) on four processes, precomputed for the hero animation.
const DEMO = {
  procs: [
    { id: 'P1', arrival: 0, completion: 11 },
    { id: 'P2', arrival: 1, completion: 10 },
    { id: 'P3', arrival: 2, completion: 5 },
    { id: 'P4', arrival: 3, completion: 9 },
  ],
  slices: [
    { p: 0, s: 0, e: 2, l: 0 }, { p: 1, s: 2, e: 4, l: 0 }, { p: 2, s: 4, e: 5, l: 0 }, { p: 0, s: 5, e: 7, l: 0 },
    { p: 3, s: 7, e: 9, l: 0 }, { p: 1, s: 9, e: 10, l: 0 }, { p: 0, s: 10, e: 11, l: 0 },
  ],
  queue: [[], [1], [2, 0], [2, 0, 3], [0, 3, 1], [3, 1], [3, 1], [1, 0], [1, 0], [0], [], []],
  end: 11,
};

function strength(pw) {
  if (!pw) return { score: 0, label: '' };
  if (pw.length < 6) return { score: 1, label: 'Too short' };
  let s = 1;
  if (pw.length >= 10) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  else if (/\d|[^A-Za-z0-9]/.test(pw) && pw.length >= 8) s += 0.5;
  s = Math.min(4, Math.floor(s));
  return { score: s, label: ['', 'Weak', 'Okay', 'Good', 'Strong'][s] };
}

const field = ({ name, label, type = 'text', ic, placeholder, autocomplete, extra = '' }) => `
  <div class="field">
    <label for="f-${name}">${label}</label>
    <div class="input-wrap">
      ${icon(ic)}
      <input class="input" id="f-${name}" name="${name}" type="${type}" placeholder="${placeholder}" autocomplete="${autocomplete}" ${type === 'email' ? 'spellcheck="false"' : ''} required>
      ${type === 'password' ? `<button type="button" class="input-action" data-act="peek" aria-label="Show password" data-silent>${icon('eye')}</button>` : ''}
    </div>
    ${extra}
  </div>`;

function formHTML(mode) {
  if (mode === 'signin') {
    return `<form class="auth-form form-swap" novalidate>
      ${field({ name: 'email', label: 'Email', type: 'email', ic: 'mail', placeholder: 'you@university.edu', autocomplete: 'email' })}
      ${field({ name: 'password', label: 'Password', type: 'password', ic: 'lock', placeholder: '••••••••', autocomplete: 'current-password' })}
      <div class="auth-error hidden" role="alert"></div>
      <button class="btn btn-ink btn-lg" type="submit">Sign in ${icon('arrow-right')}</button>
    </form>`;
  }
  return `<form class="auth-form form-swap" novalidate>
    ${field({ name: 'name', label: 'Full name', ic: 'user', placeholder: 'Ada Lovelace', autocomplete: 'name' })}
    ${field({ name: 'email', label: 'Email', type: 'email', ic: 'mail', placeholder: 'you@university.edu', autocomplete: 'email' })}
    ${field({
      name: 'password', label: 'Password', type: 'password', ic: 'lock', placeholder: 'At least 6 characters', autocomplete: 'new-password',
      extra: '<div class="strength" aria-hidden="true"><i></i><i></i><i></i><i></i></div><div class="strength-label"><span data-strength></span><span>6+ characters</span></div>',
    })}
    <div class="auth-error hidden" role="alert"></div>
    <button class="btn btn-ink btn-lg" type="submit">Create account ${icon('arrow-right')}</button>
  </form>`;
}

export function mountLogin(app, { onAuthed, toggleTheme, toggleSound, syncToggles }) {
  let mode = 'signin';
  app.innerHTML = `
  <div class="auth">
    <section class="auth-hero">
      <div>${logo()}</div>
      <div class="hero-copy">
        <span class="hero-eyebrow"><span class="badge badge-ink">C++</span> Real processes · fork() + getrusage()</span>
        <h1>Watch your CPU<br><em>make decisions.</em></h1>
        <p>Simulate FCFS, SJF, SRTF, Priority, Round Robin and MLFQ on your own workloads, step through every decision, then replay the same schedule on real Linux processes.</p>
      </div>
      <div class="hero-demo">
        <div class="hero-demo-head"><span><b>Round Robin</b> · quantum 2</span><span class="live-dot" id="demo-t">t = 0.0</span></div>
        <div id="demo-gantt"></div>
        <div class="hero-queue"><span>Ready queue</span><div class="queue-inline" id="demo-q" style="display:flex;gap:6px;position:relative;min-height:30px;align-items:center"></div></div>
      </div>
      <div class="hero-feats">
        <span class="hero-feat">${icon('layers')}7 algorithms</span>
        <span class="hero-feat">${icon('cpu')}C++ scheduling engine</span>
        <span class="hero-feat">${icon('gantt')}Animated Gantt playback</span>
        <span class="hero-feat">${icon('terminal')}Real child processes</span>
      </div>
    </section>
    <section class="auth-side">
      <div class="auth-top">
        <button class="btn btn-sm btn-ghost btn-icon" data-act="theme" data-compact="1" aria-label="Toggle theme"></button>
        <button class="btn btn-sm btn-ghost btn-icon" data-act="sound" data-compact="1" aria-label="Toggle sound"></button>
      </div>
      <div class="auth-card">
        <div>
          <h2 id="auth-title">Welcome back</h2>
          <p class="lead" id="auth-lead">Sign in to pick up your saved scenarios.</p>
        </div>
        ${segHTML([{ value: 'signin', label: 'Sign in' }, { value: 'signup', label: 'Create account' }], 'signin', { name: 'mode', block: true })}
        <div id="form-host">${formHTML('signin')}</div>
        <div class="or">or</div>
        <button class="btn btn-lg demo-btn" data-act="demo">${icon('sparkles')} Explore with the demo account</button>
        ${STATIC ? `<p class="static-login-note">${icon('info')}<span>This is the static GitHub Pages demo: accounts and scenarios are saved only in this browser. <a href="https://github.com/fast-na-ana/schedlab" target="_blank" rel="noopener">Run the C++ server</a> for real-process mode.</span></p>` : ''}
      </div>
      <div class="auth-foot"><span>SchedLab</span><span>·</span><span>Operating Systems project</span></div>
    </section>
  </div>`;
  syncToggles();

  const titleEl = app.querySelector('#auth-title');
  const leadEl = app.querySelector('#auth-lead');
  const host = app.querySelector('#form-host');

  const wireForm = () => {
    const form = host.querySelector('form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submit(form);
    });
    const pw = form.querySelector('[name=password]');
    if (mode === 'signup') {
      pw.addEventListener('input', () => {
        const s = strength(pw.value);
        const colors = ['var(--surface-3)', 'var(--bad)', 'var(--warn)', 'var(--good)', 'var(--good)'];
        form.querySelectorAll('.strength i').forEach((b, i) => (b.style.background = i < s.score ? colors[s.score] : ''));
        form.querySelector('[data-strength]').textContent = s.label;
      });
    }
    form.querySelectorAll('input').forEach((i) => i.addEventListener('input', () => {
      i.classList.remove('invalid');
      form.querySelector('.auth-error').classList.add('hidden');
    }));
  };

  const showError = (form, msg, fieldName) => {
    const box = form.querySelector('.auth-error');
    box.innerHTML = `${icon('alert')}<span>${esc(msg)}</span>`;
    box.classList.remove('hidden');
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake');
    if (fieldName) {
      const input = form.querySelector(`[name=${fieldName}]`);
      input?.classList.add('invalid');
      input?.focus();
    }
    play('error');
  };

  async function submit(form) {
    const data = Object.fromEntries(new FormData(form));
    if (mode === 'signup' && !data.name?.trim()) return showError(form, 'Please tell us your name.', 'name');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email || '')) return showError(form, 'Enter a valid email address.', 'email');
    if (!data.password) return showError(form, 'Enter your password.', 'password');
    if (mode === 'signup' && data.password.length < 6) return showError(form, 'Password must be at least 6 characters.', 'password');
    const btn = form.querySelector('[type=submit]');
    btn.classList.add('loading');
    try {
      const r = await api(mode === 'signin' ? '/api/auth/login' : '/api/auth/signup', { method: 'POST', body: data });
      play('success');
      onAuthed(r.user);
    } catch (e) {
      btn.classList.remove('loading');
      showError(form, e.message, e.status === 409 ? 'email' : e.status === 401 ? 'password' : null);
    }
  }

  wireSegs(app.querySelector('.auth-card'), (_, value) => {
    mode = value;
    titleEl.textContent = mode === 'signin' ? 'Welcome back' : 'Create your lab';
    leadEl.textContent = mode === 'signin' ? 'Sign in to pick up your saved scenarios.' : 'Save scenarios, track your runs and compare algorithms.';
    host.innerHTML = formHTML(mode);
    wireForm();
    host.querySelector('input')?.focus();
  });
  wireForm();
  setTimeout(() => host.querySelector('input')?.focus({ preventScroll: true }), 300);

  const root = app.querySelector('.auth');
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'theme') toggleTheme(e);
    else if (act === 'sound') toggleSound();
    else if (act === 'peek') {
      const input = t.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      t.innerHTML = icon(show ? 'eye-off' : 'eye');
      play('soft');
    } else if (act === 'demo') {
      t.classList.add('loading');
      try {
        const r = await api('/api/auth/demo', { method: 'POST' });
        play('success');
        onAuthed(r.user);
      } catch (err) {
        t.classList.remove('loading');
        const form = host.querySelector('form');
        showError(form, err.message);
      }
    }
  });

  // Live hero demo
  const ganttHost = app.querySelector('#demo-gantt');
  const gantt = new Gantt(ganttHost, { slices: DEMO.slices, end: DEMO.end, procs: DEMO.procs, colors: [0, 1, 2, 3] }, { mode: 'lanes', compact: true, animate: false, minUnitPx: 0 });
  const tEl = app.querySelector('#demo-t');
  const qEl = app.querySelector('#demo-q');
  let raf = 0;
  let start = performance.now();
  let lastK = -1;
  const speed = 1.6; // time units per second
  const loop = (now) => {
    let t = ((now - start) / 1000) * speed;
    if (t > DEMO.end + 2.4) {
      start = now;
      t = 0;
    }
    const tt = Math.min(DEMO.end, t);
    gantt.setTime(tt, { follow: false });
    tEl.textContent = `t = ${tt.toFixed(1)}`;
    const k = Math.min(DEMO.queue.length - 1, Math.floor(tt));
    if (k !== lastK) {
      lastK = k;
      flipList(qEl, DEMO.queue[k].map((p) => ({ key: p, html: `<i class="dot" style="${procVars(p)}"></i>${DEMO.procs[p].id}`, cls: '' })), {
        itemClass: 'qchip',
        emptyHTML: `<span class="queue-empty">${t >= DEMO.end ? 'All done ✓' : 'empty'}</span>`,
      });
      qEl.querySelectorAll('.qchip').forEach((c) => { c.style.height = '28px'; c.style.fontSize = '12px'; });
    }
    raf = requestAnimationFrame(loop);
  };
  if (reducedMotion()) gantt.setTime(DEMO.end);
  else raf = requestAnimationFrame(loop);

  return () => {
    cancelAnimationFrame(raf);
    gantt.destroy();
  };
}
