// Colour maths: sRGB <-> OKLab, gradient ramps and palette generation.

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(rgb) {
  return '#' + rgb.map((c) => Math.round(clamp01(c) * 255).toString(16).padStart(2, '0')).join('');
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

export function rgbToOklab(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLab to displayable sRGB. Out-of-gamut colours lose chroma, not hue. */
export function oklabToRgb([L, a, b]) {
  const fits = (k) => oklabToLinear([L, a * k, b * k]).every((c) => c >= -0.0005 && c <= 1.0005);
  let k = 1;
  if (!fits(1)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    k = lo;
  }
  return oklabToLinear([L, a * k, b * k]).map((c) => toGamma(clamp01(c)));
}

export const oklchToRgb = (L, C, h) => oklabToRgb([L, C * Math.cos(h), C * Math.sin(h)]);

function mixer(c0, c1, space) {
  const lerp = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
  const A = hexToRgb(c0);
  const B = hexToRgb(c1);
  if (space === 'srgb') return (t) => lerp(A, B, t);
  const a = rgbToOklab(A);
  const b = rgbToOklab(B);
  if (space === 'oklab') return (t) => oklabToRgb(lerp(a, b, t));
  const ca = Math.hypot(a[1], a[2]);
  const cb = Math.hypot(b[1], b[2]);
  let ha = Math.atan2(a[2], a[1]);
  let hb = Math.atan2(b[2], b[1]);
  // Greys have no meaningful hue, so borrow the other end's.
  if (ca < 0.02) ha = hb;
  if (cb < 0.02) hb = ha;
  let dh = hb - ha;
  if (dh > Math.PI) dh -= 2 * Math.PI;
  if (dh < -Math.PI) dh += 2 * Math.PI;
  return (t) => oklchToRgb(a[0] + (b[0] - a[0]) * t, ca + (cb - ca) * t, ha + dh * t);
}

/** Bake sorted stops into n RGBA bytes. */
export function ramp(stops, space, n = 1024) {
  const out = new Uint8Array(n * 4);
  const mixers = stops.slice(1).map((s, i) => mixer(stops[i].c, s.c, space));
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    while (k < stops.length - 2 && t > stops[k + 1].p) k++;
    const span = stops[k + 1].p - stops[k].p;
    const local = span > 1e-6 ? clamp01((t - stops[k].p) / span) : t < stops[k].p ? 0 : 1;
    const rgb = mixers[k](local);
    for (let j = 0; j < 3; j++) out[i * 4 + j] = Math.round(clamp01(rgb[j]) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function cssRamp(stops, space, n = 24, dir = '90deg') {
  const px = ramp(stops, space, n);
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(`rgb(${px[i * 4]} ${px[i * 4 + 1]} ${px[i * 4 + 2]})`);
  return `linear-gradient(${dir}, ${parts.join(',')})`;
}

export const PALETTES = [
  { name: 'Ember', c: ['#1b1036', '#c2255c', '#ff8a3d', '#ffe9b8'] },
  { name: 'Lagoon', c: ['#062a30', '#0b8f8a', '#9be8c4', '#fff3d6'] },
  { name: 'Fluoro pink + blue', c: ['#ff48b0', '#fff1e6', '#0078bf'] },
  { name: 'Sun + federal blue', c: ['#ffe800', '#ff6c2f', '#3d5588'] },
  { name: 'Orchard', c: ['#1f3d2b', '#6fae3d', '#f3e37c', '#e4572e'] },
  { name: 'Violet hour', c: ['#0e1238', '#5b3fd6', '#f29ad0', '#fde8cf'] },
  { name: 'Ice', c: ['#f4fbff', '#8ec9f0', '#2447b8', '#090d2b'] },
  { name: 'Clay', c: ['#2b1a17', '#a3452c', '#e6a57a', '#f6e8d8'] },
  { name: 'Acid', c: ['#0a0a0a', '#d4ff1f', '#f5f5f0'] },
  { name: 'Carbon', c: ['#0b0b0c', '#8d8d90', '#f6f6f4'] },
];

export const spread = (colors) => colors.map((c, i) => ({ c, p: i / (colors.length - 1) }));

/** Random palette built in OKLCH so lightness always travels somewhere. */
export function randomPalette(count = 0, rnd = Math.random) {
  const n = count || 3 + Math.floor(rnd() * 3);
  const hue = rnd() * Math.PI * 2;
  const arc = (0.5 + rnd() * 1.4) * (rnd() < 0.5 ? -1 : 1);
  const flip = rnd() < 0.4;
  const accent = rnd() < 0.4 ? Math.floor(rnd() * n) : -1;
  const colors = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const L = 0.2 + 0.75 * t + (rnd() - 0.5) * 0.1;
    const C = 0.06 + 0.17 * Math.sin(Math.PI * (0.15 + 0.75 * t));
    const h = hue + arc * t * 2 + (i === accent ? Math.PI : 0);
    colors.push(rgbToHex(oklchToRgb(clamp01(L), C, h)));
  }
  return spread(flip ? colors.reverse() : colors);
}

/** Hue (degrees) and strength (0..1) of a palette's most colourful stop. Tints the interface. */
export function paletteTint(stops) {
  let best = [0, 0];
  for (const { c } of stops) {
    const [, a, b] = rgbToOklab(hexToRgb(c));
    const chroma = Math.hypot(a, b);
    if (chroma > best[1]) best = [(Math.atan2(b, a) * 180) / Math.PI, chroma];
  }
  return { hue: Math.round(best[0] + 360) % 360, strength: Math.min(1, best[1] / 0.12) };
}
