// Marching squares: turns a grid of values into closed outlines.
// Used for text and for tracing images.
import { simplify } from './geometry.js';

/** values: w*h numbers. Returns closed flat point lists where the grid crosses `level`. */
export function contours(values, w, h, level) {
  // A border of "outside" cells guarantees that every outline closes.
  const W = w + 2;
  const at = (x, y) => (x < 1 || y < 1 || x > w || y > h ? -1e3 : values[(y - 1) * w + x - 1] - level);
  const pts = new Map();
  const links = new Map();
  const cut = (x, y, down) => {
    const id = (y * W + x) * 2 + down;
    if (!pts.has(id)) {
      const a = at(x, y);
      const b = down ? at(x, y + 1) : at(x + 1, y);
      const t = a < -900 || b < -900 ? 0.5 : a / (a - b);
      pts.set(id, down ? [x - 0.5, y - 0.5 + t] : [x - 0.5 + t, y - 0.5]);
    }
    return id;
  };
  const join = (a, b) => {
    (links.get(a) ?? links.set(a, []).get(a)).push(b);
    (links.get(b) ?? links.set(b, []).get(b)).push(a);
  };
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x <= w; x++) {
      const [a, b, c, d] = [at(x, y) >= 0, at(x + 1, y) >= 0, at(x + 1, y + 1) >= 0, at(x, y + 1) >= 0];
      const code = a * 8 + b * 4 + c * 2 + d * 1;
      if (code === 0 || code === 15) continue;
      const top = a !== b && cut(x, y, 0);
      const bottom = c !== d && cut(x, y + 1, 0);
      const left = a !== d && cut(x, y, 1);
      const right = b !== c && cut(x + 1, y, 1);
      if (code === 5) join(top, right), join(left, bottom);
      else if (code === 10) join(top, left), join(right, bottom);
      else join(...[top, bottom, left, right].filter((e) => e !== false));
    }
  }
  const out = [];
  while (links.size) {
    const start = links.keys().next().value;
    const loop = [];
    let id = start;
    while (id !== undefined && links.has(id)) {
      loop.push(...pts.get(id));
      const next = links.get(id);
      links.delete(id);
      id = next.find((n) => links.has(n));
    }
    if (loop.length >= 6) out.push(loop);
  }
  return out;
}

const area = (p) => {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return Math.abs(a / 2);
};

/** Drop crowded points of a closed outline: smoothing kinks where spacing is very uneven. */
function spaced(p, gap) {
  const out = [p[0], p[1]];
  for (let i = 2; i < p.length; i += 2) {
    const [x, y] = [p[i], p[i + 1]];
    const n = out.length;
    if (Math.hypot(x - out[n - 2], y - out[n - 1]) >= gap && Math.hypot(x - p[0], y - p[1]) >= gap) out.push(x, y);
  }
  return out;
}

export function outlinesToSubs(loops, { minArea = 4, tol = 0.35, smooth = 0 } = {}) {
  const subs = [];
  for (const loop of loops) {
    if (area(loop) < minArea) continue;
    let p = simplify([...loop, loop[0], loop[1]], tol).slice(0, -2);
    if (smooth) p = spaced(p, 3);
    if (p.length >= 6) subs.push({ p, c: 1, s: smooth });
  }
  return subs;
}

function scratch(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d', { willReadFrequently: true });
}

export const FONTS = {
  sans: '900 200px "Arial Black", "Helvetica Neue", Arial, sans-serif',
  condensed: '700 200px Impact, "Arial Narrow", sans-serif',
  serif: '700 200px Georgia, "Times New Roman", serif',
  mono: '700 200px Consolas, Menlo, monospace',
};

export function traceText(text, font = 'sans') {
  const rows = text.split('\n').slice(0, 6);
  const probe = scratch(1, 1);
  probe.font = FONTS[font] ?? FONTS.sans;
  const w = Math.min(4000, Math.ceil(Math.max(...rows.map((r) => probe.measureText(r).width)) + 80));
  const h = rows.length * 200 + 100;
  const ctx = scratch(w, h);
  ctx.font = probe.font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  rows.forEach((r, i) => ctx.fillText(r, w / 2, 150 + i * 200));
  const px = ctx.getImageData(0, 0, w, h).data;
  const grid = new Float32Array(w * h);
  for (let i = 0; i < grid.length; i++) grid[i] = px[i * 4 + 3];
  return outlinesToSubs(contours(grid, w, h, 127.5), { tol: 0.4 });
}

export function traceImage(img) {
  const k = Math.min(1, 320 / Math.max(img.width, img.height));
  const w = Math.max(2, Math.round(img.width * k));
  const h = Math.max(2, Math.round(img.height * k));
  const ctx = scratch(w, h);
  ctx.filter = 'blur(1.5px)';
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  const alpha = new Float32Array(w * h);
  let clear = 0;
  for (let i = 0; i < lum.length; i++) {
    lum[i] = 0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2];
    alpha[i] = px[i * 4 + 3];
    // The blur fades the image's own border, so only count clearly empty pixels.
    if (alpha[i] < 20) clear++;
  }
  // Cut-out images: follow the silhouette. Photos: follow three brightness levels.
  if (clear > lum.length * 0.05) {
    return outlinesToSubs(contours(alpha, w, h, 127.5), { minArea: 20, tol: 0.5, smooth: 1 });
  }
  const sorted = Float32Array.from(lum).sort();
  return [0.3, 0.55, 0.8].flatMap((q) =>
    outlinesToSubs(contours(lum, w, h, sorted[Math.floor(q * (sorted.length - 1))] + 0.01), {
      minArea: 60, tol: 0.6, smooth: 1,
    }),
  );
}

const NS = 'http://www.w3.org/2000/svg';
const GEOMETRY = {
  path: ['d'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
};

/**
 * Read outlines from an SVG file. The file itself never enters the page:
 * only geometry attributes are copied onto fresh elements.
 */
export function traceSvg(source) {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') {
    throw new Error('That SVG could not be read.');
  }
  const host = document.createElementNS(NS, 'svg');
  host.setAttribute('class', 'measure');
  const shapes = [];
  const walk = (node, parent) => {
    for (const el of node.children) {
      const attrs = GEOMETRY[el.localName];
      const group = ['g', 'svg', 'a', 'switch'].includes(el.localName);
      if (!attrs && !group) continue;
      const copy = document.createElementNS(NS, attrs ? el.localName : 'g');
      for (const name of [...(attrs ?? []), 'transform']) {
        if (el.hasAttribute(name)) copy.setAttribute(name, el.getAttribute(name));
      }
      parent.append(copy);
      if (attrs) shapes.push(copy);
      else walk(el, copy);
    }
  };
  walk(doc.documentElement, host);
  document.body.append(host);
  const subs = [];
  try {
    for (const el of shapes.slice(0, 400)) {
      let len = 0;
      try {
        len = el.getTotalLength();
      } catch {
        continue;
      }
      if (!(len > 0)) continue;
      const m = el.getCTM() ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      const n = Math.max(32, Math.min(1500, Math.round((el.getAttribute('d')?.length ?? 200) * 1.5)));
      let run = [];
      let prev = null;
      const flush = () => {
        if (run.length >= 4) subs.push({ p: run, c: 0, s: 0 });
        run = [];
      };
      for (let i = 0; i <= n; i++) {
        const q = el.getPointAtLength((len * i) / n);
        // A hop longer than the step means the pen was lifted.
        if (prev && Math.hypot(q.x - prev.x, q.y - prev.y) > (len / n) * 1.5 + 1e-6) flush();
        run.push(m.a * q.x + m.c * q.y + m.e, m.b * q.x + m.d * q.y + m.f);
        prev = q;
      }
      flush();
    }
  } finally {
    host.remove();
  }
  return subs;
}
