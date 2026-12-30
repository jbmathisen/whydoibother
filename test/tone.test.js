import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, distil, levelLines, median, reliefLines, sample, shadingMeans, subjectMask } from '../src/tone.js';
import { PALETTES, ramp, spread } from '../src/color.js';
import { defaults } from '../src/state.js';

const W = 60;
const H = 60;
const all = new Float32Array(W * H).fill(1);
/** RGBA bytes from a brightness function of pixel position. */
const photo = (fn, w = W, h = H) => Uint8Array.from({ length: w * h * 4 }, (_, i) => {
  const at = i >> 2;
  return i % 4 === 3 ? 255 : fn(at % w, (at / w) | 0);
});

test('distilling stretches a dull photo to the full range, and inverts', () => {
  const px = photo((x) => 90 + x);
  const t = distil({ px, w: W, h: H }, { detail: 0, backdrop: false });
  assert.ok(sample(t, 0, 0.5) < 0.2 && sample(t, 1, 0.5) > 0.8);
  const inv = distil({ px, w: W, h: H }, { detail: 0, backdrop: false, invert: true });
  assert.ok(sample(inv, 0, 0.5) > 0.8);
  assert.ok(distil({ px: photo(() => 128), w: W, h: H }).data.every(Number.isFinite), 'flat grey is fine');
});

test('median matches a plain sort, and removes specks but keeps edges', () => {
  const noisy = Float32Array.from({ length: W * H }, (_, i) => ((i * 7919) % 101) / 100);
  const r = 4;
  const out = median(noisy, all, W, H, r);
  for (const [x, y] of [[0, 0], [30, 30], [59, 12], [7, 58]]) {
    const near = [];
    for (let b = -r; b <= r; b++) {
      for (let a = -r; a <= r; a++) {
        if (a * a + b * b <= r * r && noisy[(y + b) * W + x + a] !== undefined && x + a >= 0 && x + a < W) near.push(noisy[(y + b) * W + x + a]);
      }
    }
    near.sort((p, q) => p - q);
    assert.ok(Math.abs(out[y * W + x] - near[Math.floor(near.length / 2)]) <= 0.011, `${x},${y}`);
  }
  const step = Float32Array.from({ length: W * H }, (_, i) => (i % W < 30 ? 0.2 : 0.8));
  step[30 * W + 10] = 1;
  const kept = median(step, all, W, H, 4);
  assert.ok(Math.abs(kept[30 * W + 10] - 0.2) < 0.01, 'speck gone');
  assert.ok(kept[30 * W + 28] < 0.25 && kept[30 * W + 31] > 0.75, 'edge still sharp');
});

test('the subject is cut from a shaded backdrop; without one the whole photo is used', () => {
  const [w, h] = [160, 160];
  const inside = (x, y) => Math.hypot(x - 80, y - 76) < 45;
  const mask = subjectMask(photo((x, y) => (inside(x, y) ? 215 : 40 + y * 0.5), w, h), w, h);
  let wrong = 0;
  for (let i = 0; i < w * h; i++) if (mask[i] >= 0.5 !== inside(i % w, (i / w) | 0)) wrong++;
  assert.ok(wrong / (w * h) < 0.02, `${wrong} wrong`);
  assert.ok(subjectMask(photo(() => 128, w, h), w, h).every((v) => v === 1));
});

test('level borders are closed, finite lines inside the canvas', () => {
  const form = distil({ px: photo((x, y) => 255 - Math.hypot(x - 30, y - 30) * 5), w: W, h: H }, { backdrop: false });
  const subs = levelLines(form, 4, { w: 600, h: 600 });
  assert.ok(subs.length >= 3);
  for (const { p, c } of subs) {
    assert.equal(c, 1);
    assert.ok(p.every((v) => v >= 0 && v <= 600));
  }
});

test('calibrated bands average brighter as the photo gets brighter, for every palette', () => {
  for (const { name, c } of PALETTES) {
    for (const colors of [c, [...c].reverse()]) {
      const stops = spread(colors);
      const px = ramp(stops, 'oklab', 256);
      const light = (t) => {
        const i = Math.round(t * 255) * 4;
        return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      };
      const lut = calibrate(stops, 'oklab');
      const mean = (m) => {
        let s = 0;
        for (let i = 0; i < 400; i++) s += light(((i + 0.5) / 400) ** (1 / m - 1));
        return s / 400;
      };
      const steps = [0, 50, 100, 150, 200, 255].map((i) => mean(lut[i]));
      for (let i = 1; i < steps.length; i++) assert.ok(steps[i] >= steps[i - 1] - 0.5, `${name} ${steps}`);
      assert.ok(steps.at(-1) - steps[0] > 40, `${name} has range`);
    }
  }
});

test('relief lines never cross, even at full strength over noise', () => {
  const noisy = { data: Float32Array.from({ length: W * H }, (_, i) => ((i * 7919) % 101) / 100), w: W, h: H };
  const s = { ...defaults(), w: 600, h: 600 };
  const subs = reliefLines(noisy, s, { count: 40, relief: 100 });
  for (let k = 1; k < subs.length; k++) {
    for (let i = 1; i < subs[k].p.length; i += 2) assert.ok(subs[k].p[i] > subs[k - 1].p[i]);
  }
  const rings = reliefLines(noisy, { ...s, mode: 'radial' }, { count: 20, relief: 100 });
  assert.ok(rings.every((r) => r.c === 1 && r.p.every(Number.isFinite)));
});

test('the shader gets 17 usable shading samples', () => {
  const m = shadingMeans(spread(PALETTES[0].c), 'oklab');
  assert.equal(m.length, 17);
  assert.ok(m.every((v) => v > 0 && v < 1));
});
