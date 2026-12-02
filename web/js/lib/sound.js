// Synthesised UI sound effects (Web Audio API — no audio files needed).

import { local } from './util.js';

let ctx = null;
let master = null;
let enabled = local.get('sl.sound', true);
let lastPlayed = 0;

function ensure() {
  if (!enabled) return false;
  try {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 4;
      master = ctx.createGain();
      master.gain.value = 0.22;
      master.connect(comp);
      comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  } catch {
    return false;
  }
}

function tone({ freq, to, type = 'sine', dur = 0.08, gain = 0.5, attack = 0.004, delay = 0, pan = 0 }) {
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = g;
  if (pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    g.connect(p);
    node = p;
  }
  osc.connect(g);
  node.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noise({ dur = 0.15, gain = 0.2, from = 800, to = 3000, q = 1.2, delay = 0 }) {
  const t0 = ctx.currentTime + delay;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = q;
  f.frequency.setValueAtTime(from, t0);
  f.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + dur * 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f);
  f.connect(g);
  g.connect(master);
  src.start(t0);
}

const SOUNDS = {
  tap: () => tone({ freq: 1250, dur: 0.03, gain: 0.18, type: 'sine' }),
  soft: () => tone({ freq: 900, dur: 0.035, gain: 0.12, type: 'sine' }),
  select: () => {
    tone({ freq: 660, dur: 0.06, gain: 0.22, type: 'triangle' });
    tone({ freq: 990, dur: 0.08, gain: 0.16, type: 'triangle', delay: 0.04 });
  },
  toggleOn: () => {
    tone({ freq: 520, dur: 0.06, gain: 0.2, type: 'triangle' });
    tone({ freq: 780, dur: 0.08, gain: 0.2, type: 'triangle', delay: 0.05 });
  },
  toggleOff: () => {
    tone({ freq: 780, dur: 0.06, gain: 0.18, type: 'triangle' });
    tone({ freq: 520, dur: 0.08, gain: 0.18, type: 'triangle', delay: 0.05 });
  },
  nav: () => noise({ dur: 0.16, gain: 0.05, from: 600, to: 2400, q: 0.9 }),
  pop: () => tone({ freq: 500, to: 1100, dur: 0.09, gain: 0.25, type: 'sine' }),
  remove: () => tone({ freq: 620, to: 240, dur: 0.14, gain: 0.22, type: 'triangle' }),
  run: () => {
    noise({ dur: 0.35, gain: 0.06, from: 300, to: 4000, q: 0.7 });
    tone({ freq: 220, to: 880, dur: 0.32, gain: 0.14, type: 'sawtooth' });
    [523.25, 659.25, 783.99].forEach((f, i) => tone({ freq: f, dur: 0.22, gain: 0.18, type: 'triangle', delay: 0.18 + i * 0.06 }));
  },
  success: () => [659.25, 880, 1318.5].forEach((f, i) => tone({ freq: f, dur: 0.18, gain: 0.2, type: 'triangle', delay: i * 0.07 })),
  error: () => {
    tone({ freq: 220, to: 150, dur: 0.18, gain: 0.22, type: 'square' });
    tone({ freq: 160, to: 110, dur: 0.22, gain: 0.18, type: 'square', delay: 0.1 });
  },
  warn: () => tone({ freq: 440, dur: 0.12, gain: 0.18, type: 'triangle' }),
  arrive: () => tone({ freq: 1480, dur: 0.06, gain: 0.12, type: 'sine', pan: -0.3 }),
  dispatch: () => tone({ freq: 880, to: 1320, dur: 0.07, gain: 0.14, type: 'triangle', pan: 0.2 }),
  preempt: () => tone({ freq: 700, to: 420, dur: 0.1, gain: 0.15, type: 'triangle' }),
  complete: () => {
    tone({ freq: 1046.5, dur: 0.4, gain: 0.16, type: 'sine' });
    tone({ freq: 1568, dur: 0.3, gain: 0.08, type: 'sine', delay: 0.02 });
  },
  finish: () => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone({ freq: f, dur: 0.5, gain: 0.16, type: 'triangle', delay: i * 0.09 })),
  whoosh: () => noise({ dur: 0.28, gain: 0.08, from: 2500, to: 400, q: 0.8 }),
  type: () => tone({ freq: 1800 + Math.random() * 400, dur: 0.015, gain: 0.05, type: 'square' }),
  star: () => [880, 1174.7, 1568].forEach((f, i) => tone({ freq: f, dur: 0.12, gain: 0.14, type: 'sine', delay: i * 0.05 })),
};

/** Plays a named sound. `throttle` drops sounds played within that many ms of the previous one. */
export function play(name, { throttle = 0 } = {}) {
  if (!enabled || !SOUNDS[name]) return;
  const now = performance.now();
  if (throttle && now - lastPlayed < throttle) return;
  if (!ensure()) return;
  lastPlayed = now;
  try { SOUNDS[name](); } catch { /* audio is best-effort */ }
}

export const soundOn = () => enabled;

export function setSound(on) {
  enabled = on;
  local.set('sl.sound', on);
  if (on) {
    ensure();
    play('toggleOn');
  }
}
