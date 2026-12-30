// "Surprise me": small recipes that make a finished picture to start from.
import { newId } from './state.js';
import { PALETTES, randomPalette, spread } from './color.js';

const path = (p, c = 0, s = 1) => ({ p, c, s });
const shape = (...subs) => ({ id: newId(), subs });

export function ellipseSub(cx, cy, rx, ry, n = 24) {
  const p = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    p.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
  }
  return path(p, 1, 1);
}

function wave(w, h, y, amp, freq, phase) {
  const p = [];
  for (let i = -1; i <= 25; i++) {
    const x = (i / 24) * w;
    p.push(x, y + amp * Math.sin((x / w) * freq * Math.PI * 2 + phase));
  }
  return shape(path(p));
}

const RECIPES = {
  dunes(w, h, r) {
    const n = 3 + Math.floor(r() * 4);
    const phase = r() * 6;
    const freq = 0.4 + r() * 0.9;
    return {
      shapes: Array.from({ length: n }, (_, i) =>
        wave(w, h, (h * (i + 0.9)) / (n + 0.6), h * (0.05 + r() * 0.09), freq * (0.8 + r() * 0.4), phase + i * 0.9)),
    };
  },
  moons(w, h, r) {
    const m = Math.min(w, h);
    const n = 2 + Math.floor(r() * 3);
    const cx = w * (0.4 + r() * 0.2);
    const cy = h * (0.4 + r() * 0.2);
    const drift = (r() - 0.5) * 0.2;
    return {
      angle: Math.round(r() * 12 - 6) * 15,
      shapes: Array.from({ length: n }, (_, i) => {
        const k = m * 0.42 * (1 - i / (n + 0.4));
        return shape(ellipseSub(cx + drift * i * m, cy + drift * i * m * 0.6, k, k));
      }),
    };
  },
  folds(w, h, r) {
    const n = 3 + Math.floor(r() * 3);
    return {
      angle: [0, 0, 30, -30, 90][Math.floor(r() * 5)],
      shapes: Array.from({ length: n }, () =>
        shape(path([w * (r() * 0.5 - 0.1), h * r(), w * (0.6 + r() * 0.5), h * r()], 0, 0))),
    };
  },
  bloom(w, h, r) {
    const m = Math.min(w, h);
    const petals = 3 + Math.floor(r() * 5);
    const rings = 2 + Math.floor(r() * 3);
    return {
      mode: 'radial',
      shapes: Array.from({ length: rings }, (_, j) => {
        const p = [];
        const R = (m * 0.46 * (j + 1)) / rings;
        const count = petals * 8;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2;
          const k = R * (0.8 + 0.2 * Math.cos(a * petals + j * 1.2));
          p.push(w / 2 + k * Math.cos(a), h / 2 + k * Math.sin(a));
        }
        return shape(path(p, 1, 1));
      }),
    };
  },
  arches(w, h, r) {
    const n = 3 + Math.floor(r() * 3);
    return {
      shapes: Array.from({ length: n }, (_, i) => {
        const k = (n - i) / n;
        const base = h * 1.02;
        const rx = w * 0.46 * k;
        const top = h * (1 - 0.88 * k);
        const p = [w / 2 - rx, base];
        for (let a = 0; a <= 16; a++) {
          const th = Math.PI - (a / 16) * Math.PI;
          p.push(w / 2 + rx * Math.cos(th), top + rx * 0.9 - rx * 0.9 * Math.sin(th));
        }
        p.push(w / 2 + rx, base);
        return shape(path(p, 0, 0));
      }),
    };
  },
};

export function surprise(state, rnd = Math.random) {
  const names = Object.keys(RECIPES);
  const made = RECIPES[names[Math.floor(rnd() * names.length)]](state.w, state.h, rnd);
  return {
    mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, sym: 'none', steps: 0, bias: 0,
    fold: rnd() < 0.3 ? 'mirror' : 'restart',
    repeats: rnd() < 0.2 ? 2 : 1,
    grain: Math.round(8 + rnd() * 34),
    stops: rnd() < 0.5 ? spread(PALETTES[Math.floor(rnd() * PALETTES.length)].c) : randomPalette(0, rnd),
    ...made,
  };
}

export function opening(state) {
  const { w, h } = state;
  return {
    shapes: [
      wave(w, h, h * 0.36, h * 0.09, 0.8, 0.4),
      shape(ellipseSub(w * 0.62, h * 0.34, w * 0.2, w * 0.2)),
      wave(w, h, h * 0.58, h * 0.08, 1.0, 2.2),
      wave(w, h, h * 0.78, h * 0.06, 0.9, 4.4),
    ],
  };
}
