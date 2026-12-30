// Portraits in the picture: keeps the photo, reads its highs and lows for the visible crop,
// and hands the renderer what it needs. Results are cached, so drawing stays cheap.
import { distil, formTexture, levelLines, reliefLines, sample, shadingMeans, subjectMask } from './tone.js';

const MODES = { lines: 1, planes: 2, contours: 3, flat: 4 };
const FULL = 420; // long side of the picture we analyse
const DRAFT = 240; // the same while a slider or the photo is being dragged, and for tiles
const MAX_SIDE = 4000;

let onReady = () => {};
export const whenPhotoReady = (fn) => (onReady = fn);

/** Small least-recently-used cache. */
function cache(size) {
  const map = new Map();
  return {
    get: (key) => {
      const hit = map.get(key);
      if (hit !== undefined) {
        map.delete(key);
        map.set(key, hit);
      }
      return hit;
    },
    set: (key, value) => {
      map.set(key, value);
      if (map.size > size) map.delete(map.keys().next().value);
      return value;
    },
  };
}
const photos = cache(4);
const forms = cache(10);
const lines = cache(8);
const means = cache(24);

const fit = (w, h, long) => {
  const k = long / Math.max(w, h);
  return [Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))];
};

function scaled(img, w, h, [sx, sy, sw, sh] = [0, 0, img.width, img.height]) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff'; // behind transparent pictures
  x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  return c;
}
const pixels = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;

/** Shrink a picture to what a project needs to carry. */
export function packPhoto(img, long = 900, quality = 0.82) {
  const [w, h] = fit(img.width, img.height, Math.min(long, Math.max(img.width, img.height)));
  return scaled(img, w, h).toDataURL('image/jpeg', quality);
}

/** Decode the photo in a state. Resolves to null when there is none or it is damaged. */
export function loadPhoto(src) {
  if (!src) return Promise.resolve(null);
  let entry = photos.get(src);
  if (!entry) {
    entry = photos.set(src, { photo: null });
    entry.promise = (async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      if (Math.max(img.naturalWidth, img.naturalHeight) > MAX_SIDE) throw new Error('too large');
      const canvas = scaled(img, img.naturalWidth, img.naturalHeight);
      const [w, h] = fit(canvas.width, canvas.height, FULL);
      entry.photo = { canvas, w: canvas.width, h: canvas.height, mask: { data: subjectMask(pixels(scaled(canvas, w, h)), w, h), w, h } };
      return entry.photo;
    })().catch(() => null);
    entry.promise.then((photo) => onReady(photo, src));
  }
  return entry.promise;
}

/** The part of the photo that fills the canvas, as fractions of the photo: [left, top, width, height]. */
export function crop(photo, { w, h, zoom, photoX, photoY }) {
  const k = Math.min(photo.w / w, photo.h / h) / (zoom / 100);
  const [cw, ch] = [(w * k) / photo.w, (h * k) / photo.h];
  const keep = (v, size) => Math.min(1 - size, Math.max(0, v - size / 2));
  return [keep(photoX, cw), keep(photoY, ch), cw, ch];
}

const ready = (state) => (state.photo ? photos.get(state.photo)?.photo ?? null : null);

/** Where the photo ends up after dragging it by a distance in document units. */
export function panned(state, dx, dy) {
  const photo = ready(state);
  if (!photo) return {};
  const [x, y, w, h] = crop(photo, state);
  const [nx, ny] = crop(photo, { ...state, photoX: x + w / 2 - (dx / state.w) * w, photoY: y + h / 2 - (dy / state.h) * h });
  return { photoX: nx + w / 2, photoY: ny + h / 2 };
}

/** Zoom that shows a given share of the photo's height. */
export function zoomFor(state, share) {
  const photo = ready(state);
  return photo ? Math.round(Math.min(350, Math.max(100, (crop(photo, { ...state, zoom: 100 })[3] / share) * 100))) : 100;
}

function formOf(photo, s, draft) {
  const base = [s.photo, s.w / s.h, s.zoom, s.photoX, s.photoY, s.simplify, s.detail, s.negative, s.cutout].join('|');
  const full = forms.get(`${base}|${FULL}`);
  if (full) return full;
  const size = draft ? DRAFT : FULL;
  const key = `${base}|${size}`;
  const hit = forms.get(key);
  if (hit) return hit;
  const [w, h] = fit(s.w, s.h, size);
  const [x, y, cw, ch] = crop(photo, s);
  const px = pixels(scaled(photo.canvas, w, h, [x * photo.w, y * photo.h, cw * photo.w, ch * photo.h]));
  // The backdrop is found on the whole photo, where there is backdrop to see.
  const mask = new Float32Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = sample(photo.mask, x + (((i % w) + 0.5) / w) * cw, y + ((((i / w) | 0) + 0.5) / h) * ch);
  }
  const form = distil({ px, w, h }, { simplify: s.simplify, detail: s.detail, invert: s.negative, backdrop: s.cutout, mask });
  form.texture = formTexture(form);
  form.key = key;
  return forms.set(key, form);
}

/** Everything the renderer needs for this state's portrait, or null when it has none (yet). */
export function portraitFor(s, draft = false) {
  if (!s.photo) return null;
  const photo = ready(s);
  if (!photo) {
    loadPhoto(s.photo);
    return null;
  }
  const form = formOf(photo, s, draft);
  let shapes = [];
  if (s.style === 'planes' || s.style === 'lines') {
    const key = [form.key, s.style, s.w, s.h, s.levels, s.lines, s.relief, s.mode, s.angle, s.cx, s.cy].join('|');
    shapes = lines.get(key) ?? lines.set(key, [{
      id: 0,
      subs: s.style === 'planes' ? levelLines(form, s.levels, s) : reliefLines(form, s, { count: s.lines, relief: s.relief }),
    }]);
  }
  const inks = `${s.space}|${s.stops.map((x) => x.c + x.p)}`;
  return {
    mode: MODES[s.style], form: form.texture, shapes, levels: s.levels, shade: s.shade / 100,
    backdrop: s.backdrop / 100, plain: s.behind === 'plain', means: means.get(inks) ?? means.set(inks, shadingMeans(s.stops, s.space)),
  };
}

/** Is this point on the head rather than the backdrop? */
export function onSubject(s, x, y) {
  const photo = ready(s);
  if (!photo) return false;
  const form = formOf(photo, s, true);
  return sample({ data: form.mask, w: form.w, h: form.h }, x / s.w, y / s.h) >= 0.5;
}

/** A state for sharing by link, with a much smaller copy of the photo. */
export async function lightCopy(state) {
  const photo = await loadPhoto(state.photo);
  return photo ? { ...state, photo: packPhoto(photo.canvas, 420, 0.6) } : state;
}
