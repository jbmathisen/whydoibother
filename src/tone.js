// Portraits: distil a photo to its highs and lows and hand them to the gradient engine.
import { ramp } from './color.js';
import { contours, outlinesToSubs } from './trace.js';

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/** Three box blurs, close to a gaussian. */
export function blur(src, w, h, radius) {
  const r = Math.round(radius);
  if (r < 1) return Float32Array.from(src);
  let a = Float32Array.from(src);
  let b = new Float32Array(a.length);
  const pass = (from, to, n, m, step, jump) => {
    for (let j = 0; j < m; j++) {
      const o = j * jump;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[o + Math.min(n - 1, Math.max(0, i)) * step];
      for (let i = 0; i < n; i++) {
        to[o + i * step] = sum / (2 * r + 1);
        sum += from[o + Math.min(n - 1, i + r + 1) * step] - from[o + Math.max(0, i - r) * step];
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(a, b, w, h, 1, w);
    pass(b, a, h, w, w, 1);
  }
  return a;
}

/** Blur that ignores pixels outside the mask, so the backdrop never bleeds into the subject. */
function blurInside(src, mask, w, h, radius) {
  const top = blur(src.map((v, i) => v * mask[i]), w, h, radius);
  const under = blur(mask, w, h, radius);
  return top.map((v, i) => (under[i] > 1e-3 ? v / under[i] : src[i]));
}

/**
 * Separate the subject from a plain backdrop. The backdrop is grown inward from the frame and
 * stops at sharp changes. How sharp is found automatically: try several, and keep the silhouette
 * with the shortest outline for its size, since leaks and leftovers both make it ragged.
 * px is RGBA bytes.
 */
export function subjectMask(px, w, h) {
  const n = w * h;
  const channel = (fn) => blur(Float32Array.from({ length: n }, (_, i) => fn(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])), w, h, 1);
  // Colour counts for more than brightness: stone and skin are warm, studio backdrops are not,
  // and a shadow changes brightness but hardly colour.
  const planes = [
    channel((r, g, b) => 0.7 * (0.299 * r + 0.587 * g + 0.114 * b)),
    channel((r, g, b) => 2.2 * (r - b)),
    channel((r, g, b) => 2.2 * (r - g)),
  ];
  const cx = w / 2;
  const cy = h * 0.45;
  let best = null;
  let bestScore = 0;
  for (let limit = 34; limit >= 5; limit *= 0.84) {
    const back = growBackdrop(planes, w, h, limit);
    const smooth = blur(Float32Array.from(back, (v) => 1 - v), w, h, Math.min(w, h) / 130);
    const piece = largest(Uint8Array.from(smooth, (v) => (v > 0.5 ? 1 : 0)), w, h);
    const open = largest(piece.map((v) => 1 - v), w, h, true);
    let area = 0;
    let middle = 0;
    let centre = 0;
    let edge = 0;
    for (let i = 0; i < n; i++) {
      if (open[i]) continue;
      area++;
      if (open[i - 1] || open[i + 1] || open[i - w] || open[i + w]) edge++;
    }
    const size = Math.min(w, h) * 0.16;
    for (let y = Math.round(cy - size); y < cy + size; y++) {
      for (let x = Math.round(cx - size); x < cx + size; x++) {
        middle++;
        if (!open[y * w + x]) centre++;
      }
    }
    const score = area / (edge * edge);
    if (area / n > 0.08 && area / n < 0.75 && centre / middle > 0.85 && score > bestScore) {
      best = open;
      bestScore = score;
    }
  }
  if (best) {
    // The softened colours stop the flood about two pixels early; trim that rim of backdrop.
    const trimmed = blur(Float32Array.from(best, (v) => 1 - v), w, h, 2).map((v) => (v > 0.8 ? 1 : 0));
    return blur(trimmed, w, h, Math.min(w, h) / 200);
  }
  // Nothing believable (a close-up, or a busy scene): use the whole picture.
  return new Float32Array(n).fill(1);
}

/** Flood from the frame, carrying a slowly adapting idea of what the backdrop looks like. */
function growBackdrop(planes, w, h, limit) {
  const n = w * h;
  const out = new Uint8Array(n);
  const ref = planes.map((p) => Float32Array.from(p));
  const queue = new Int32Array(n);
  let tail = 0;
  const push = (i) => {
    out[i] = 1;
    queue[tail++] = i;
  };
  // The bottom edge is left out: busts and shoulders usually touch it.
  for (let x = 0; x < w; x++) push(x);
  for (let y = 1; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= n || out[j]) continue;
      const d = Math.hypot(planes[0][j] - ref[0][i], planes[1][j] - ref[1][i], planes[2][j] - ref[2][i]);
      if (d > limit) continue;
      for (let c = 0; c < 3; c++) ref[c][j] = ref[c][i] * 0.85 + planes[c][j] * 0.15;
      push(j);
    }
  }
  return out;
}

/** Largest connected piece, or with `edges` every piece that touches the frame. */
function largest(on, w, h, edges = false) {
  const label = new Int32Array(on.length);
  const stack = [];
  const keep = new Set();
  let id = 0;
  let best = 0;
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || label[s]) continue;
    id++;
    let size = 0;
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      size++;
      if (edges && (x === 0 || x === w - 1 || i < w || i >= on.length - w)) keep.add(id);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < on.length && on[j] && !label[j]) {
          label[j] = id;
          stack.push(j);
        }
      }
    }
    if (!edges && size > best) {
      best = size;
      keep.clear();
      keep.add(id);
    }
  }
  return Uint8Array.from(label, (v) => (v && keep.has(v) ? 1 : 0));
}

/** Median over a disc, counting only pixels inside the mask. Melts detail but keeps edges crisp. */
export function median(src, mask, w, h, radius) {
  const r = Math.round(radius);
  if (r < 1) return Float32Array.from(src);
  const q = Uint8Array.from(src, (v) => Math.round(clamp01(v) * 255));
  const reach = Array.from({ length: 2 * r + 1 }, (_, i) => Math.floor(Math.sqrt(r * r - (i - r) ** 2)));
  const out = Float32Array.from(src);
  const hist = new Int32Array(256);
  for (let y = 0; y < h; y++) {
    hist.fill(0);
    let count = 0;
    let mid = 0;
    let below = 0; // how many counted values are darker than mid
    const add = (x, yy, by) => {
      if (x < 0 || x >= w || yy < 0 || yy >= h) return;
      const i = yy * w + x;
      if (mask[i] < 0.5) return;
      hist[q[i]] += by;
      count += by;
      if (q[i] < mid) below += by;
    };
    for (let k = -r; k <= r; k++) for (let x = -reach[k + r]; x <= reach[k + r]; x++) add(x, y + k, 1);
    for (let x = 0; x < w; x++) {
      if (x) {
        for (let k = -r; k <= r; k++) {
          add(x + reach[k + r], y + k, 1);
          add(x - 1 - reach[k + r], y + k, -1);
        }
      }
      if (!count || mask[y * w + x] < 0.5) continue;
      const half = count / 2;
      while (below > half) below -= hist[--mid];
      while (below + hist[mid] <= half && mid < 255) below += hist[mid++];
      out[y * w + x] = mid / 255;
    }
  }
  return out;
}

/**
 * Distil a photo to its highs and lows.
 * simplify melts detail into broad planes; detail lifts local contrast first, so eyes, lips and
 * brow survive the melting. Returns a smooth 0..1 height field and the subject mask.
 */
export function distil({ px, w, h }, { simplify = 45, detail = 50, backdrop = true, invert = false, mask: known = null } = {}) {
  const n = w * h;
  const size = Math.min(w, h);
  const mask = !backdrop ? new Float32Array(n).fill(1) : known ?? subjectMask(px, w, h);
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;

  // Stretch using the subject's tones only.
  const inside = lum.filter((_, i) => mask[i] > 0.5).sort();
  const lo = inside[Math.floor(inside.length * 0.02)] ?? 0;
  const hi = inside[Math.floor(inside.length * 0.98)] ?? 1;
  let f = lum.map((v) => clamp01((v - lo) / Math.max(0.02, hi - lo)));

  const near = blurInside(f, mask, w, h, size / 110);
  const around = blurInside(f, mask, w, h, size / 11);
  const k = (detail / 100) * 1.8;
  f = near.map((v, i) => {
    const t = v + (v - around[i]) * k - 0.5;
    return clamp01(0.5 + (0.5 * Math.tanh(t * 1.4)) / Math.tanh(0.7));
  });

  const r = 1 + (simplify / 100) ** 1.3 * size * 0.045;
  f = median(median(f, mask, w, h, r), mask, w, h, r * 0.7);
  f = blurInside(f, mask, w, h, 1 + size / 260);

  // Share the levels out: halfway towards every level covering the same area.
  const order = f.filter((_, i) => mask[i] > 0.5).sort();
  const rank = new Float32Array(257);
  let at = 0;
  for (let i = 0; i <= 256; i++) {
    while (at < order.length && order[at] <= i / 256) at++;
    rank[i] = at / Math.max(1, order.length);
  }
  const even = (v) => {
    const p = clamp01(v) * 256;
    const i = Math.min(255, Math.floor(p));
    return rank[i] + (rank[i + 1] - rank[i]) * (p - i);
  };
  f = f.map((v) => {
    const t = 0.5 * v + 0.5 * even(v);
    return Math.min(0.999, Math.max(0.001, invert ? 1 - t : t));
  });
  f = blurInside(f, mask, w, h, 1);
  return { data: f, mask, w, h };
}

/** The borders between levels, plus the subject's own outline, as closed lines. */
export function levelLines(form, levels, doc) {
  const { data, mask, w, h } = form;
  const [sx, sy] = [doc.w / w, doc.h / h];
  const subs = [];
  const add = (grid, level) => {
    for (const { p, c, s } of outlinesToSubs(contours(grid, w, h, level), { minArea: 6, tol: 0.25 })) {
      subs.push({ p: p.map((v, i) => v * (i % 2 ? sy : sx)), c, s });
    }
  };
  // Outside the subject the field is dropped to zero, so every level border also follows the outline.
  if (mask.some((v) => v < 0.5)) add(mask, 0.5);
  const cut = data.map((v, i) => (mask[i] >= 0.5 ? v : NaN));
  for (let i = 1; i < levels; i++) add(extend(cut, w, h), i / levels);
  return subs;
}

/** Continue the field a little past the outline so level borders run cleanly up to it. */
function extend(field, w, h) {
  let a = Float32Array.from(field);
  for (let pass = 0; pass < 2; pass++) {
    const b = Float32Array.from(a);
    for (let i = 0; i < a.length; i++) {
      if (!Number.isNaN(a[i])) continue;
      let sum = 0;
      let count = 0;
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j >= 0 && j < a.length && !Number.isNaN(a[j])) {
          sum += a[j];
          count++;
        }
      }
      if (count) b[i] = sum / count;
    }
    a = b;
  }
  return a.map((v) => (Number.isNaN(v) ? 0 : v));
}

/** Bilinear sample at 0..1 coordinates; edges extend outward. */
export function sample({ data, w, h }, x, y) {
  const fx = Math.min(w - 1, Math.max(0, x * w - 0.5));
  const fy = Math.min(h - 1, Math.max(0, y * h - 0.5));
  const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
  const [jx, jy] = [Math.min(w - 1, ix + 1), Math.min(h - 1, iy + 1)];
  const [tx, ty] = [fx - ix, fy - iy];
  const top = data[iy * w + ix] * (1 - tx) + data[iy * w + jx] * tx;
  const low = data[jy * w + ix] * (1 - tx) + data[jy * w + jx] * tx;
  return top * (1 - ty) + low * ty;
}

/**
 * The gradient does the shading. Raising a ramp position to the power (1/m - 1) makes a
 * band average to position m, so the shader only needs the right m for each brightness.
 * This returns 256 values of m, solved for the lightness of this particular palette.
 */
export function calibrate(stops, space) {
  const n = 256;
  const px = ramp(stops, space, n);
  const light = Array.from({ length: n }, (_, i) => (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255);
  const tries = 96;
  const means = [];
  for (let k = 0; k < tries; k++) {
    const m = 0.04 + (0.92 * k) / (tries - 1);
    const g = 1 / m - 1;
    let sum = 0;
    for (let i = 0; i < 128; i++) sum += light[Math.round(((i + 0.5) / 128) ** g * (n - 1))];
    means.push([m, sum / 128]);
  }
  // Follow the stretch between the darkest and lightest average, where brightness only climbs.
  let dark = 0;
  let bright = 0;
  means.forEach(([, v], i) => {
    if (v < means[dark][1]) dark = i;
    if (v > means[bright][1]) bright = i;
  });
  const dir = bright >= dark ? 1 : -1;
  const [low, high] = [means[dark][1], means[bright][1]];
  const out = new Float32Array(256);
  let at = dark;
  for (let i = 0; i < 256; i++) {
    const want = low + ((high - low) * i) / 255;
    while (at !== bright && means[at][1] < want) at += dir;
    out[i] = means[at][0];
  }
  return out;
}

/** What the shader needs: height and mask side by side. */
export function formTexture({ data, mask, w, h }) {
  const out = new Float32Array(w * h * 2);
  for (let i = 0; i < data.length; i++) {
    out[i * 2] = data[i];
    out[i * 2 + 1] = mask[i];
  }
  return { data: out, w, h };
}

/**
 * Lines that rise over the highs and sink into the lows.
 * Each line keeps its distance from the last one, so they never cross.
 */
export function reliefLines(tone, state, { count = 60, relief = 50 } = {}) {
  const { w, h } = state;
  const n = 360;
  const soft = { ...tone, data: blur(tone.data, tone.w, tone.h, Math.min(tone.w, tone.h) / 90) };
  const radial = state.mode === 'radial';
  const a = (state.angle * Math.PI) / 180;
  const [sin, cos] = [Math.sin(a), Math.cos(a)];
  const U = (w * Math.abs(cos) + h * Math.abs(sin)) / 2;
  const cx = state.cx * w;
  const cy = state.cy * h;
  const reach = radial
    ? Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy))
    : w * Math.abs(sin) + h * Math.abs(cos);
  const gap = reach / count;
  const lift = (relief / 100) * gap * 3;
  const point = radial
    ? (i, v) => [cx + v * Math.cos((i / n) * Math.PI * 2), cy + v * Math.sin((i / n) * Math.PI * 2)]
    : (i, v) => {
        const u = (i / n) * 2 * U - U;
        return [w / 2 + u * cos + (v - reach / 2) * sin, h / 2 - u * sin + (v - reach / 2) * cos];
      };
  const floor = new Float32Array(n + 1).fill(radial ? 0 : -Infinity);
  const extra = Math.ceil(lift / gap) + 1; // lines beyond the edge that lift into view
  const subs = [];
  for (let k = 1; k <= count + extra; k++) {
    const p = [];
    const steps = radial ? n - 1 : n;
    for (let i = 0; i <= steps; i++) {
      const base = k * gap;
      const [x, y] = point(i, base);
      const v = Math.max(floor[i] + gap * 0.18, base - lift * sample(soft, x / w, y / h));
      floor[i] = v;
      p.push(...point(i, v));
    }
    subs.push({ p, c: radial ? 1 : 0, s: 0 });
  }
  return subs;
}

/** 17 samples of the calibration, for the shader. */
export function shadingMeans(stops, space) {
  const lut = calibrate(stops, space);
  return Float32Array.from({ length: 17 }, (_, i) => lut[Math.min(255, i * 16)]);
}
