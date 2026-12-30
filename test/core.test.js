import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCrossings, flatten, scanFrame, scenePolylines, simplify, symmetryMatrices } from '../src/geometry.js';
import { hexToRgb, oklabToRgb, ramp, randomPalette, rgbToHex, rgbToOklab } from '../src/color.js';
import { LIMITS, Store, decodeLink, defaults, encodeLink, sanitize } from '../src/state.js';
import { contours } from '../src/trace.js';
import { crc32, zip } from '../src/export.js';
import { surprise } from '../src/compose.js';

const line = (...p) => ({ id: 1, subs: [{ p, c: 0, s: 0 }] });
const scan = (patch, rows = 100) => {
  const s = { ...defaults(), w: 100, h: 100, ...patch };
  const x = buildCrossings(scenePolylines(s), scanFrame(s), rows);
  return (r) => {
    const at = r * x.cols * 2;
    return Array.from({ length: x.data[at] }, (_, i) => x.data[at + 2 + i * 2]);
  };
};

test('a horizontal line cuts only the columns it covers', () => {
  const row = scan({ shapes: [line(20, 70, 60, 70)] });
  assert.deepEqual(row(19), []);
  assert.deepEqual(row(20), [20]);
  assert.deepEqual(row(59), [20]);
  assert.deepEqual(row(60), []);
});

test('crossings are sorted and joined segments cut once', () => {
  const row = scan({ shapes: [line(0, 80, 100, 80), line(0, 20, 50, 20, 100, 20)] });
  for (let r = 0; r < 100; r++) assert.deepEqual(row(r), [-30, 30]);
});

test('turning the scan by 90 degrees reads across instead of down', () => {
  const row = scan({ angle: 90, shapes: [line(30, 0, 30, 100)] });
  for (let r = 0; r < 100; r++) assert.ok(Math.abs(row(r)[0] + 20) < 1e-4);
});

test('radial rays meet a surrounding square exactly once', () => {
  const box = { id: 1, subs: [{ p: [20, 20, 80, 20, 80, 80, 20, 80], c: 1, s: 0 }] };
  const row = scan({ mode: 'radial', shapes: [box] }, 360);
  for (let r = 0; r < 360; r++) {
    const a = ((r + 0.5) / 360) * Math.PI * 2;
    const want = 30 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    assert.equal(row(r).length, 1, `ray ${r}`);
    assert.ok(Math.abs(row(r)[0] - want) < 1e-3);
  }
});

test('the crossing buffer grows for busy drawings', () => {
  const shapes = Array.from({ length: 90 }, (_, i) => line(0, 5 + i, 100, 5 + i));
  assert.equal(scan({ shapes })(50).length, 90);
});

test('wobble loops seamlessly', () => {
  const s = { ...defaults(), wobble: 60, shapes: [line(0, 0, 900, 900)] };
  const [a] = scenePolylines(s, 0);
  const [b] = scenePolylines(s, 1);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6));
});

test('simplify keeps ends and corners; smoothing passes through its points', () => {
  assert.deepEqual(simplify([0, 0, 5, 0.01, 10, 0, 10, 10], 0.5), [0, 0, 10, 0, 10, 10]);
  const f = flatten({ p: [0, 0, 10, 10, 20, 0], c: 0, s: 1 });
  assert.deepEqual(f.slice(-2), [20, 0]);
  assert.equal(symmetryMatrices('r6').length, 6);
  assert.equal(symmetryMatrices('nope').length, 1);
});

test('colour round trips and ramps hit their ends', () => {
  for (const hex of ['#000000', '#ffffff', '#ff48b0', '#0078bf', '#123456']) {
    assert.equal(rgbToHex(oklabToRgb(rgbToOklab(hexToRgb(hex)))), hex);
  }
  for (const space of ['oklab', 'oklch', 'srgb']) {
    const px = ramp([{ c: '#ff0000', p: 0 }, { c: '#0000ff', p: 1 }], space, 64);
    assert.deepEqual([...px.slice(0, 3)], [255, 0, 0]);
    assert.deepEqual([...px.slice(-4, -1)], [0, 0, 255]);
  }
  // Coincident stops must not divide by zero.
  ramp([{ c: '#ff0000', p: 0.5 }, { c: '#0000ff', p: 0.5 }], 'oklab', 8);
  for (let i = 0; i < 50; i++) assert.ok(randomPalette().every((s) => /^#[0-9a-f]{6}$/.test(s.c)));
});

test('share links round trip', async () => {
  const s = { ...defaults(), angle: 33, shapes: [line(1.5, 2, 3, 4)] };
  const back = await decodeLink(await encodeLink(s));
  assert.equal(back.angle, 33);
  assert.deepEqual(back.shapes[0].subs, s.shapes[0].subs);
});

test('hostile input is cleaned', () => {
  const s = sanitize({
    w: 1e9, h: 'x', angle: NaN, mode: '<script>', paper: 'url(x)', overprint: 'yes', extra: 1,
    stops: [{ c: 'red', p: 0 }, { c: '#ffffff', p: 5 }],
    shapes: [null, { subs: [{ p: [1, 2, 3] }, { p: [1, 2, 'a', 4] }, { p: [1, 2, 3, 4], c: 'x' }] }],
  });
  assert.equal(s.w, LIMITS.size);
  assert.equal(s.h, 1200);
  assert.equal(s.mode, 'linear');
  assert.equal(s.paper, '#f7f3e8');
  assert.equal(s.overprint, false);
  assert.equal('extra' in s, false);
  assert.deepEqual(s.stops, defaults().stops);
  assert.deepEqual(s.shapes.map((x) => x.subs), [[{ p: [1, 2, 3, 4], c: 1, s: 0 }]]);
  for (const junk of [null, 3, [], 'x']) assert.ok(sanitize(junk).stops.length >= 2);
});

test('surprise always yields a valid document', () => {
  for (let i = 0; i < 200; i++) {
    const s = { ...defaults(), ...surprise(defaults()) };
    const clean = sanitize(JSON.parse(JSON.stringify(s)));
    assert.equal(clean.shapes.length, s.shapes.length);
    assert.deepEqual(clean.stops, s.stops);
  }
});

test('undo treats a drag as one step', () => {
  const st = new Store({ n: 0 }, () => {});
  st.set({ n: 1 });
  st.set({ n: 2 });
  st.commit();
  st.commit();
  assert.equal(st.past.length, 1);
  st.undo();
  assert.equal(st.state.n, 0);
  st.redo();
  assert.equal(st.state.n, 2);
});

test('contours close around a blob and its hole', () => {
  const [w, h] = [20, 20];
  const v = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - 9.5, y - 9.5);
    v[y * w + x] = r < 8 && r > 3 ? 1 : 0;
  }
  assert.equal(contours(v, w, h, 0.5).length, 2);
  assert.equal(contours(new Float32Array(400).fill(1), w, h, 0.5).length, 1);
});

test('zip has a correct checksum and directory', () => {
  const data = new TextEncoder().encode('123456789');
  assert.equal(crc32(data), 0xcbf43926);
  const z = zip([['a.txt', data], ['b.txt', data]]);
  const end = new DataView(z.buffer, z.length - 22);
  assert.equal(end.getUint32(0, true), 0x06054b50);
  assert.equal(end.getUint16(10, true), 2);
  assert.equal(new DataView(z.buffer, end.getUint32(16, true)).getUint32(0, true), 0x02014b50);
});
