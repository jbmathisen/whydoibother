// The document: defaults, validation, undo history and share links.
import { spread, PALETTES } from './color.js';

export const LIMITS = { shapes: 400, subs: 3000, numbers: 160000, stops: 8, size: 8000, photo: 1.5e6 };

// [default, min, max, whole numbers only]
export const NUMBERS = {
  w: [1200, 64, LIMITS.size, true],
  h: [1200, 64, LIMITS.size, true],
  angle: [0, -180, 180],
  cx: [0.5, -0.5, 1.5],
  cy: [0.5, -0.5, 1.5],
  repeats: [1, 1, 12, true],
  steps: [0, 0, 16, true],
  bias: [0, -100, 100],
  grain: [18, 0, 100],
  grainSize: [1, 1, 8],
  shift: [0, 0, 40],
  flow: [0, 0, 4, true],
  sway: [0, 0, 90],
  wobble: [0, 0, 100],
  secs: [6, 2, 20, true],
  // Portrait. photoX and photoY are the point of the photo at the middle of the canvas.
  zoom: [100, 100, 350],
  photoX: [0.5, 0, 1],
  photoY: [0.45, 0, 1],
  simplify: [55, 0, 100],
  levels: [3, 2, 16, true],
  detail: [55, 0, 100],
  shade: [80, 0, 100],
  backdrop: [25, 0, 100],
  relief: [45, 0, 100],
  lines: [72, 8, 160, true],
};

export const CHOICES = {
  mode: ['linear', 'radial'],
  space: ['oklab', 'oklch', 'srgb'],
  fold: ['restart', 'mirror'],
  style: ['contours', 'planes', 'flat', 'lines'],
  behind: ['art', 'plain'],
  sym: ['none', 'x', 'y', 'xy', 'r2', 'r3', 'r4', 'r5', 'r6', 'r8'],
};

const JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const HEX = /^#[0-9a-f]{6}$/;
let nextId = 1;
export const newId = () => nextId++;

export function defaults() {
  const s = { photo: '', cutout: true, negative: false, overprint: false, paper: '#f7f3e8', stops: spread(PALETTES[0].c), shapes: [] };
  for (const k in NUMBERS) s[k] = NUMBERS[k][0];
  for (const k in CHOICES) s[k] = CHOICES[k][0];
  return s;
}

/** Links and files come from strangers. Rebuild a clean state from whatever arrives. */
export function sanitize(raw) {
  const s = defaults();
  if (!raw || typeof raw !== 'object') return s;
  for (const k in NUMBERS) {
    const [, min, max, whole] = NUMBERS[k];
    if (Number.isFinite(raw[k])) {
      const v = Math.min(max, Math.max(min, raw[k]));
      s[k] = whole ? Math.round(v) : v;
    }
  }
  for (const k in CHOICES) if (CHOICES[k].includes(raw[k])) s[k] = raw[k];
  s.overprint = raw.overprint === true;
  s.cutout = raw.cutout !== false;
  s.negative = raw.negative === true;
  if (typeof raw.photo === 'string' && raw.photo.length <= LIMITS.photo && JPEG.test(raw.photo)) s.photo = raw.photo;
  if (HEX.test(raw.paper)) s.paper = raw.paper;
  if (Array.isArray(raw.stops)) {
    const stops = raw.stops
      .filter((x) => x && HEX.test(x.c) && Number.isFinite(x.p))
      .slice(0, LIMITS.stops)
      .map((x) => ({ c: x.c, p: Math.min(1, Math.max(0, x.p)) }))
      .sort((a, b) => a.p - b.p);
    if (stops.length >= 2) s.stops = stops;
  }
  let subs = 0;
  let numbers = 0;
  for (const shape of Array.isArray(raw.shapes) ? raw.shapes.slice(0, LIMITS.shapes) : []) {
    const clean = [];
    for (const sub of Array.isArray(shape?.subs) ? shape.subs : []) {
      const p = sub?.p;
      if (!Array.isArray(p) || p.length < 4 || p.length % 2) continue;
      if (++subs > LIMITS.subs || (numbers += p.length) > LIMITS.numbers) break;
      if (!p.every((n) => Number.isFinite(n) && Math.abs(n) < 1e5)) continue;
      clean.push({ p: p.slice(), c: sub.c ? 1 : 0, s: sub.s ? 1 : 0 });
    }
    if (clean.length) s.shapes.push({ id: newId(), subs: clean });
  }
  return s;
}

export function serialize(state) {
  const r = (n) => Math.round(n * 10) / 10;
  return JSON.stringify({
    v: 1,
    ...state,
    shapes: state.shapes.map((sh) => ({ subs: sh.subs.map((sub) => ({ ...sub, p: sub.p.map(r) })) })),
  });
}

/** Undo history. States are immutable, so keeping them is just keeping references. */
export class Store {
  constructor(state, onChange) {
    this.state = state;
    this.saved = state;
    this.past = [];
    this.future = [];
    this.onChange = onChange;
  }
  /** Live change, not yet an undo step. */
  set(patch) {
    this.state = { ...this.state, ...patch };
    this.onChange(false);
  }
  /** Finish a change: everything since the last commit becomes one undo step. */
  commit(patch) {
    if (patch) this.state = { ...this.state, ...patch };
    if (this.state !== this.saved) {
      this.past.push(this.saved);
      if (this.past.length > 200) this.past.shift();
      this.future = [];
      this.saved = this.state;
    }
    this.onChange(true);
  }
  revert() {
    this.state = this.saved;
    this.onChange(false);
  }
  step(from, to) {
    // An unfinished edit is dropped before moving through history.
    if (!from.length) return;
    to.push(this.saved);
    this.state = this.saved = from.pop();
    this.onChange(true);
  }
  undo() {
    this.step(this.past, this.future);
  }
  redo() {
    this.step(this.future, this.past);
  }
}

const MAX_JSON = 6e6;

async function pump(bytes, stream, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('That link is too large.');
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export async function encodeLink(state) {
  const bytes = await pump(new TextEncoder().encode(serialize(state)), new CompressionStream('deflate-raw'));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function decodeLink(text) {
  const bin = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const json = await pump(bytes, new DecompressionStream('deflate-raw'), MAX_JSON);
  return sanitize(JSON.parse(new TextDecoder().decode(json)));
}
