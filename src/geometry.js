// Geometry. A shape is { id, subs: [{ p: [x,y,x,y...], c: closed 0|1, s: smooth 0|1 }] }.
// Points are document pixels. Sub-paths are never mutated, so flattening is cached per object.

const TAU = Math.PI * 2;

/** Ramer-Douglas-Peucker on a flat point list. */
export function simplify(p, tol) {
  const n = p.length / 2;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = tol;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(p[i * 2], p[i * 2 + 1], p[a * 2], p[a * 2 + 1], p[b * 2], p[b * 2 + 1]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}

export function segDist(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

const cache = new WeakMap();

/** Turn a sub-path into a plain polyline: smoothing applied, closing point added. */
export function flatten(sub) {
  let out = cache.get(sub);
  if (!out) cache.set(sub, (out = build(sub)));
  return out;
}

function build({ p, c, s }) {
  const n = p.length / 2;
  if (!s || n < 3) return c && n > 2 ? [...p, p[0], p[1]] : p.slice();
  const at = c
    ? (i) => ((i % n) + n) % n
    : (i) => Math.max(0, Math.min(n - 1, i));
  const out = [p[0], p[1]];
  const last = c ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const [a, b, d, e] = [at(i - 1) * 2, at(i) * 2, at(i + 1) * 2, at(i + 2) * 2];
    const steps = Math.max(2, Math.min(16, Math.ceil(Math.hypot(p[d] - p[b], p[d + 1] - p[b + 1]) / 5)));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      for (let j = 0; j < 2; j++) {
        const [p0, p1, p2, p3] = [p[a + j], p[b + j], p[d + j], p[e + j]];
        out.push(
          0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t),
        );
      }
    }
  }
  return out;
}

export function mapShape(shape, fn) {
  return {
    ...shape,
    subs: shape.subs.map((sub) => {
      const p = new Array(sub.p.length);
      for (let i = 0; i < p.length; i += 2) {
        const q = fn(sub.p[i], sub.p[i + 1]);
        p[i] = q[0];
        p[i + 1] = q[1];
      }
      return { ...sub, p };
    }),
  };
}

export function bounds(shape) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const sub of shape.subs) {
    const f = flatten(sub);
    for (let i = 0; i < f.length; i += 2) {
      x0 = Math.min(x0, f[i]);
      x1 = Math.max(x1, f[i]);
      y0 = Math.min(y0, f[i + 1]);
      y1 = Math.max(y1, f[i + 1]);
    }
  }
  return { x0, y0, x1, y1 };
}

export function shapeDist(shape, x, y) {
  let best = Infinity;
  for (const sub of shape.subs) {
    const f = flatten(sub);
    for (let i = 0; i + 3 < f.length; i += 2) {
      best = Math.min(best, segDist(x, y, f[i], f[i + 1], f[i + 2], f[i + 3]));
    }
  }
  return best;
}

/** Scale and centre a shape to sit inside a fraction of the canvas. */
export function fitShape(shape, w, h, fraction = 0.7) {
  const b = bounds(shape);
  const k = Math.min((w * fraction) / Math.max(1, b.x1 - b.x0), (h * fraction) / Math.max(1, b.y1 - b.y0));
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  return mapShape(shape, (x, y) => [(x - cx) * k + w / 2, (y - cy) * k + h / 2]);
}

/** 2x2 matrices (applied about the canvas centre) for each symmetry setting. */
export function symmetryMatrices(sym) {
  const id = [1, 0, 0, 1];
  if (sym === 'x') return [id, [-1, 0, 0, 1]];
  if (sym === 'y') return [id, [1, 0, 0, -1]];
  if (sym === 'xy') return [id, [-1, 0, 0, 1], [1, 0, 0, -1], [-1, 0, 0, -1]];
  const n = /^r[2-9]$/.test(sym) ? Number(sym[1]) : 1;
  return Array.from({ length: n }, (_, i) => {
    const c = Math.cos((TAU * i) / n);
    const s = Math.sin((TAU * i) / n);
    return [c, -s, s, c];
  });
}

function subdivide(f, max) {
  const out = [f[0], f[1]];
  for (let i = 2; i < f.length; i += 2) {
    const [ax, ay, bx, by] = [f[i - 2], f[i - 1], f[i], f[i + 1]];
    const n = Math.min(200, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / max)));
    for (let k = 1; k <= n; k++) out.push(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
  }
  return out;
}

/**
 * Every polyline that cuts the canvas, relative to the canvas centre.
 * phase (0..1) drives the wobble; whole-number cycles keep the loop seamless.
 */
export function scenePolylines(state, phase = 0) {
  const { w, h, wobble } = state;
  const size = Math.min(w, h);
  const amp = (wobble / 100) * size * 0.12;
  const mats = symmetryMatrices(state.sym);
  const lines = [];
  state.shapes.forEach((shape, si) => {
    for (const sub of shape.subs) {
      let f = flatten(sub);
      if (f.length < 4) continue;
      if (amp > 0) {
        f = subdivide(f, size / 40);
        const k = TAU / size;
        const a = TAU * phase;
        for (let i = 0; i < f.length; i += 2) {
          const [x, y] = [f[i], f[i + 1]];
          f[i] = x + amp * 0.6 * Math.sin(a + y * k * 1.3 + si * 1.7);
          f[i + 1] = y + amp * Math.sin(a + x * k * 1.1 + si * 2.3);
        }
      }
      for (const [a, b, c, d] of mats) {
        const out = new Float64Array(f.length);
        for (let i = 0; i < f.length; i += 2) {
          const x = f[i] - w / 2;
          const y = f[i + 1] - h / 2;
          out[i] = a * x + b * y;
          out[i + 1] = c * x + d * y;
        }
        lines.push(out);
      }
    }
  });
  return lines;
}

/** Coordinate frame of the scan: u picks a scanline, v runs along it. */
export function scanFrame(state, angleDeg = state.angle) {
  const { w, h } = state;
  if (state.mode === 'radial') {
    const cx = (state.cx - 0.5) * w;
    const cy = (state.cy - 0.5) * h;
    return {
      radial: true, cx, cy,
      u0: 0, uLen: TAU, v0: 0, v1: Math.hypot(w / 2 + Math.abs(cx), h / 2 + Math.abs(cy)),
    };
  }
  const a = (angleDeg * Math.PI) / 180;
  const s = Math.sin(a);
  const c = Math.cos(a);
  const U = (w * Math.abs(c) + h * Math.abs(s)) / 2;
  const V = (w * Math.abs(s) + h * Math.abs(c)) / 2;
  return { radial: false, px: c, py: -s, dx: s, dy: c, u0: -U, uLen: 2 * U, v0: -V, v1: V };
}

export const MAX_CROSSINGS = 1023;

/**
 * For each scanline, the sorted places where a line cuts it.
 * Row layout is [count, lines already passed before the canvas starts] then [v, dv/du] pairs, uploaded straight to the GPU.
 * The slope lets the shader place edges exactly between scanlines.
 */
export function buildCrossings(lines, frame, rows, reuse) {
  let cols = reuse?.cols ?? 32;
  for (;;) {
    const need = cols * rows * 2;
    const data = reuse?.data?.length === need ? reuse.data : new Float32Array(need);
    const max = fill(lines, frame, rows, cols, data);
    if (max < cols || cols > MAX_CROSSINGS) return { data, cols, rows };
    cols = Math.min(MAX_CROSSINGS + 1, cols * 2);
    reuse = null;
  }
}

function fill(lines, fr, rows, cols, data) {
  const stride = cols * 2;
  for (let r = 0; r < rows; r++) data[r * stride] = data[r * stride + 1] = 0;
  const du = fr.uLen / rows;
  let max = 0;

  const insert = (r, v, slope) => {
    const base = r * stride;
    // Still counted, so folding stays in step where a line slides off the edge.
    if (v <= fr.v0) data[base + 1]++;
    if (!(v > fr.v0 && v < fr.v1)) return;
    const n = data[base];
    if (n + 1 > max) max = n + 1;
    if (n + 1 >= cols) return;
    let i = base + n * 2;
    while (i > base && data[i] > v) {
      data[i + 2] = data[i];
      data[i + 3] = data[i + 1];
      i -= 2;
    }
    data[i + 2] = v;
    data[i + 3] = slope;
    data[base] = n + 1;
  };

  for (const f of lines) {
    for (let i = 0; i + 3 < f.length; i += 2) {
      if (fr.radial) {
        const ax = f[i] - fr.cx;
        const ay = f[i + 1] - fr.cy;
        const bx = f[i + 2] - fr.cx;
        const by = f[i + 3] - fr.cy;
        const cross = ax * by - ay * bx;
        if (Math.abs(cross) < 1e-9) continue;
        const [sx, sy, ex, ey] = cross > 0 ? [ax, ay, bx, by] : [bx, by, ax, ay];
        const len = Math.hypot(ex - sx, ey - sy);
        const dist = Math.abs(cross) / len; // origin to the segment's line
        const phi = Math.atan2(-(ex - sx), ey - sy); // direction of that perpendicular
        // Both segments at a vertex must round it to the same ray, or a ray slips through the gap.
        const first = Math.ceil(Math.atan2(sy, sx) / du - 0.5);
        let stop = Math.ceil(Math.atan2(ey, ex) / du - 0.5);
        if (stop < first) stop += rows;
        for (let k = first; k < stop; k++) {
          const rel = (k + 0.5) * du - phi;
          const v = dist / Math.cos(rel);
          insert(((k % rows) + rows) % rows, v, v * Math.tan(rel));
        }
      } else {
        const ua = f[i] * fr.px + f[i + 1] * fr.py;
        const va = f[i] * fr.dx + f[i + 1] * fr.dy;
        const ub = f[i + 2] * fr.px + f[i + 3] * fr.py;
        const vb = f[i + 2] * fr.dx + f[i + 3] * fr.dy;
        if (ua === ub) continue;
        const slope = (vb - va) / (ub - ua);
        const first = Math.max(0, Math.ceil((Math.min(ua, ub) - fr.u0) / du - 0.5));
        const stop = Math.min(rows, Math.ceil((Math.max(ua, ub) - fr.u0) / du - 0.5));
        for (let r = first; r < stop; r++) insert(r, va + (fr.u0 + (r + 0.5) * du - ua) * slope, slope);
      }
    }
  }
  return max;
}
