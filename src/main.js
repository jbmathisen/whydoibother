// Interface: wires the page to the store, the renderer and the exporters.
import { Renderer } from './renderer.js';
import { Store, defaults, sanitize, encodeLink, decodeLink, serialize, newId, LIMITS } from './state.js';
import { bounds, fitShape, flatten, mapShape, shapeDist, simplify } from './geometry.js';
import { PALETTES, cssRamp, paletteTint, ramp, randomPalette, rgbToHex, spread } from './color.js';
import { surprise, ellipseSub } from './compose.js';
import { traceImage, traceSvg, traceText } from './trace.js';
import { lightCopy, loadPhoto, onSubject, packPhoto, panned, whenPhotoReady, zoomFor } from './portrait.js';
import { download, fitsScale, projectFile, recordLoop, risoZip, toPng } from './export.js';

const $ = (id) => document.getElementById(id);
const SAVE_KEY = 'whydoibother.project';
const stage = $('stage');
const art = $('art');
const overlay = $('overlay');

let renderer;
try {
  renderer = new Renderer($('canvas'));
} catch (e) {
  console.error(e);
  $('hint').textContent = 'This tool needs WebGL2, which this browser or graphics card does not offer.';
  throw e;
}

let tool = 'draw';
let selected = null; // shape id
let hovered = null;
let stop = 0; // selected colour stop
let playing = false;
let phase = 0;
let busy = false; // exporting: the canvas belongs to the exporter
let view = { w: 1, h: 1 }; // canvas size in CSS pixels
let dirty = false;
const narrow = matchMedia('(max-width: 760px)');

const store = new Store(defaults(), changed);
const isBlank = (s) => !s.shapes.length && !s.photo;
// Untouched: no lines, no photo and every setting at its default. Canvas size does not count.
const isClean = (s) => isBlank(s) && serialize(s) === serialize({ ...defaults(), w: s.w, h: s.h });
const DRAW_HINT = $('hint').textContent;
let lastPicture = null; // the picture from the previous visit, or the one just cleared

// ---------------------------------------------------------------- drawing the screen

function changed(final) {
  const s = store.state;
  if (!s.shapes.some((x) => x.id === selected)) selected = null;
  stop = Math.min(stop, s.stops.length - 1);
  renderer.draft = !final;
  layout();
  syncPanel();
  if (final) {
    save();
    drawTiles();
  }
}

// Tiles show the visitor's own picture with one option changed. They get their own small renderer.
const thumbs = new Renderer(document.createElement('canvas'));
thumbs.draft = true;

function drawTile(button, patch) {
  const out = button.querySelector('canvas');
  const s = { ...store.state, ...patch };
  const k = Math.max(out.width / s.w, out.height / s.h);
  const [w, h] = [Math.max(1, Math.round(s.w * k)), Math.max(1, Math.round(s.h * k))];
  thumbs.render({ ...s, grain: s.grain * 0.35, shift: s.shift * 1.5 }, w, h);
  out.getContext('2d').drawImage(thumbs.canvas, (out.width - w) / 2, (out.height - h) / 2);
}

let tilesQueued = false;
function drawTiles() {
  if (tilesQueued) return;
  tilesQueued = true;
  requestAnimationFrame(() => {
    tilesQueued = false;
    for (const b of document.querySelectorAll('section:not([hidden]) .tiles button')) {
      if (b.closest('[hidden]')) continue;
      drawTile(b, b.patch);
    }
  });
}

function tile(label, patch, small, onclick) {
  const b = document.createElement('button');
  const c = document.createElement('canvas');
  c.width = small ? 104 : 264;
  c.height = small ? 104 : 132;
  b.append(c, label);
  b.patch = patch;
  b.onclick = onclick;
  return b;
}

function paint() {
  dirty = false;
  if (busy) return;
  const s = store.state;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  renderer.render(s, Math.max(1, Math.round(view.w * dpr)), Math.max(1, Math.round(view.h * dpr)), {
    phase: playing ? phase : 0,
  });
}

function redraw() {
  if (dirty) return;
  dirty = true;
  requestAnimationFrame(paint);
}

function layout() {
  const s = store.state;
  const box = stage.getBoundingClientRect();
  const small = box.width < 520;
  const pad = small ? 10 : 40;
  const foot = small ? 46 : 60;
  const k = Math.max(0.01, Math.min((box.width - pad * 2) / s.w, (box.height - pad - foot) / s.h));
  view = { w: s.w * k, h: s.h * k };
  art.style.width = `${view.w}px`;
  art.style.height = `${view.h}px`;
  art.style.left = `${(box.width - view.w) / 2}px`;
  art.style.top = `${pad + (box.height - pad - foot - view.h) / 2}px`;
  overlay.setAttribute('viewBox', `0 0 ${s.w} ${s.h}`);
  drawOverlay();
  redraw();
}

let last = 0;
function tick(now) {
  if (!playing) return;
  phase = (phase + Math.min(100, now - last) / (store.state.secs * 1000)) % 1;
  last = now;
  paint();
  requestAnimationFrame(tick);
}

function setPlaying(on) {
  if (on && !playing) {
    const s = store.state;
    if (!s.flow && !s.wobble && !(s.sway && s.mode === 'linear')) store.commit({ flow: 1 });
    last = performance.now();
    phase = 0;
    playing = true;
    requestAnimationFrame(tick);
  } else playing = on;
  $('play').classList.toggle('playing', playing);
  $('play').querySelector('span').textContent = playing ? 'Stop' : 'Play';
  drawOverlay();
  redraw();
}

const unit = () => store.state.w / view.w; // document units per CSS pixel

function svg(name, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}

function pathData(shape) {
  let d = '';
  for (const sub of shape.subs) {
    const f = flatten(sub);
    for (let i = 0; i < f.length; i += 2) d += `${i ? 'L' : 'M'}${f[i].toFixed(1)} ${f[i + 1].toFixed(1)}`;
  }
  return d;
}

function corners(b) {
  return { nw: [b.x0, b.y0], ne: [b.x1, b.y0], se: [b.x1, b.y1], sw: [b.x0, b.y1] };
}

const spinner = (b) => [(b.x0 + b.x1) / 2, b.y0 - 28 * unit()];

function drawOverlay() {
  overlay.replaceChildren();
  if (tool !== 'select' || playing) return;
  const s = store.state;
  const px = unit();
  for (const shape of s.shapes) {
    const d = pathData(shape);
    if (shape.id === selected || shape.id === hovered) {
      overlay.append(svg('path', { d, class: 'under' }), svg('path', { d, class: 'over' }));
    } else if (!s.photo) overlay.append(svg('path', { d, class: 'faint' }));
  }
  const active = s.shapes.find((x) => x.id === selected);
  if (active) {
    const b = bounds(active);
    overlay.append(svg('rect', { x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0, class: 'faint' }));
    for (const [x, y] of Object.values(corners(b))) {
      overlay.append(svg('rect', { x: x - 5 * px, y: y - 5 * px, width: 10 * px, height: 10 * px, class: 'handle' }));
    }
    const [x, y] = spinner(b);
    overlay.append(svg('circle', { cx: x, cy: y, r: 6 * px, class: 'handle' }));
  }
  if (s.mode === 'radial') {
    const [x, y, r] = [s.cx * s.w, s.cy * s.h, 11 * px];
    const d = `M${x - r} ${y}H${x + r}M${x} ${y - r}V${y + r}`;
    overlay.append(svg('path', { d, class: 'under' }), svg('path', { d, class: 'over' }));
  }
}

// ---------------------------------------------------------------- tools

function setTool(next) {
  tool = next;
  stage.dataset.active = tool;
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === tool);
  hovered = null;
  if (tool !== 'select') selected = null;
  $('remove').disabled = selected === null;
  drawOverlay();
}

function select(id) {
  selected = id;
  $('remove').disabled = id === null;
  drawOverlay();
}

function docPoint(e) {
  const r = art.getBoundingClientRect();
  return [(e.clientX - r.left) * unit(), (e.clientY - r.top) * unit()];
}

function shapeAt(x, y) {
  if (onSubject(store.state, x, y)) return null; // lines run behind the head
  let best = null;
  let near = 10 * unit();
  for (const shape of store.state.shapes) {
    const d = shapeDist(shape, x, y);
    if (d <= near) {
      near = d;
      best = shape;
    }
  }
  return best;
}

const replaceShape = (shape) => ({ shapes: store.state.shapes.map((x) => (x.id === shape.id ? shape : x)) });

let drag = null; // { pointer, move(point, event), end(cancelled) }

function startDrawing([x0, y0]) {
  const before = store.state.shapes;
  const id = newId();
  const raw = [x0, y0];
  let shape = null;
  const show = (subs) => {
    shape = { id, subs };
    store.set({ shapes: [...before, shape] });
  };
  const constrain = (x, y, shift) => {
    let [dx, dy] = [x - x0, y - y0];
    if (shift && tool === 'line') {
      const step = Math.PI / 12;
      const a = Math.round(Math.atan2(dy, dx) / step) * step;
      const len = Math.hypot(dx, dy);
      [dx, dy] = [Math.cos(a) * len, Math.sin(a) * len];
    } else if (shift) {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      [dx, dy] = [Math.sign(dx) * m, Math.sign(dy) * m];
    }
    return [x0 + dx, y0 + dy];
  };
  return {
    move([x, y], e) {
      if (tool === 'draw') {
        for (const c of e.getCoalescedEvents?.() ?? []) raw.push(...docPoint(c));
        raw.push(x, y);
        show([{ p: raw.slice(), c: 0, s: 0 }]);
        return;
      }
      const [a, b] = constrain(x, y, e.shiftKey);
      if (tool === 'line') show([{ p: [x0, y0, a, b], c: 0, s: 0 }]);
      if (tool === 'rect') show([{ p: [x0, y0, a, y0, a, b, x0, b], c: 1, s: 0 }]);
      if (tool === 'ellipse') {
        show([ellipseSub((x0 + a) / 2, (y0 + b) / 2, Math.abs(a - x0) / 2, Math.abs(b - y0) / 2)]);
      }
    },
    end(cancelled) {
      const b = shape && bounds(shape);
      if (cancelled || !b || Math.hypot(b.x1 - b.x0, b.y1 - b.y0) < 4 * unit()) return store.revert();
      if (before.length >= LIMITS.shapes) {
        store.revert();
        return toast(`That's ${LIMITS.shapes} lines, which is the limit.`);
      }
      if (tool === 'draw') show([{ p: simplify(raw, 1.2 * unit()), c: 0, s: 1 }]);
      $('hint').classList.add('gone');
      store.commit();
    },
  };
}

function startSelecting([x0, y0]) {
  const s = store.state;
  const grab = 11 * unit();
  const near = ([x, y]) => Math.hypot(x - x0, y - y0) < grab;
  const end = (cancelled) => (cancelled ? store.revert() : store.commit());
  if (s.mode === 'radial' && near([s.cx * s.w, s.cy * s.h])) {
    const clamp = (n) => Math.min(1.5, Math.max(-0.5, n));
    return { move: ([x, y]) => store.set({ cx: clamp(x / s.w), cy: clamp(y / s.h) }), end };
  }
  const active = s.shapes.find((x) => x.id === selected);
  if (active) {
    const b = bounds(active);
    const [mx, my] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
    if (near(spinner(b))) {
      return {
        move([x, y], e) {
          let a = Math.atan2(y - my, x - mx) + Math.PI / 2;
          if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
          const [c, n] = [Math.cos(a), Math.sin(a)];
          store.set(replaceShape(mapShape(active, (p, q) => [
            mx + (p - mx) * c - (q - my) * n, my + (p - mx) * n + (q - my) * c,
          ])));
        },
        end,
      };
    }
    const at = corners(b);
    const opposite = { nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' };
    const corner = Object.keys(at).find((k) => near(at[k]));
    if (corner) {
      const [fx, fy] = at[opposite[corner]];
      const [gx, gy] = at[corner];
      return {
        move([x, y], e) {
          let kx = Math.abs(gx - fx) < 1 ? 1 : (x - fx) / (gx - fx);
          let ky = Math.abs(gy - fy) < 1 ? 1 : (y - fy) / (gy - fy);
          if (!e.shiftKey) kx = ky = Math.max(0.02, Math.abs(gx - fx) > Math.abs(gy - fy) ? kx : ky);
          store.set(replaceShape(mapShape(active, (p, q) => [fx + (p - fx) * kx, fy + (q - fy) * ky])));
        },
        end,
      };
    }
  }
  const hit = shapeAt(x0, y0);
  select(hit?.id ?? null);
  if (!hit && s.photo) return { move: ([x, y]) => store.set(panned(s, x - x0, y - y0)), end };
  if (!hit) return null;
  return {
    move: ([x, y]) => store.set(replaceShape(mapShape(hit, (p, q) => [p + x - x0, q + y - y0]))),
    end,
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag || busy || e.target.closest('.under-art')) return;
  document.activeElement?.blur?.();
  if (playing) setPlaying(false);
  const point = docPoint(e);
  const action = tool === 'select' ? startSelecting(point) : startDrawing(point);
  if (!action) return;
  drag = { pointer: e.pointerId, ...action };
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  if (drag) {
    if (e.pointerId === drag.pointer) drag.move(docPoint(e), e);
  } else if (tool === 'select' && !playing) {
    const id = shapeAt(...docPoint(e))?.id ?? null;
    if (id !== hovered) {
      hovered = id;
      drawOverlay();
    }
  }
});
function finish(e, cancelled) {
  if (!drag || (e && e.pointerId !== drag.pointer)) return;
  const { end } = drag;
  drag = null;
  end(cancelled);
}
stage.addEventListener('pointerup', (e) => finish(e, false));
stage.addEventListener('pointercancel', (e) => finish(e, true));

function removeSelected() {
  if (selected === null) return;
  store.commit({ shapes: store.state.shapes.filter((x) => x.id !== selected) });
  select(null);
}

function addShape(subs, fraction) {
  const s = store.state;
  const numbers = subs.reduce((n, x) => n + x.p.length, 0);
  if (!subs.length) return toast('No outlines found in that.');
  if (numbers > LIMITS.numbers / 2 || s.shapes.length >= LIMITS.shapes) return toast('That is too detailed to add.');
  const shape = fitShape({ id: newId(), subs }, s.w, s.h, fraction);
  setTool('select');
  selected = shape.id;
  store.commit({ shapes: [...s.shapes, shape] });
}

// ---------------------------------------------------------------- panel

const WHEN = {
  linear: (s) => s.mode === 'linear',
  radial: (s) => s.mode === 'radial',
  overprint: (s) => s.overprint,
  photo: (s) => s.photo,
  nophoto: (s) => !s.photo,
  cutout: (s) => s.cutout,
  levels: (s) => s.style !== 'lines',
  lines: (s) => s.style === 'lines',
  shade: (s) => s.style !== 'flat',
};

function syncPanel() {
  const s = store.state;
  for (const el of document.querySelectorAll('[data-key]')) {
    const v = s[el.dataset.key];
    if (el.value !== String(v)) el.value = v;
    if (el.type === 'range') {
      const text = v === 0 && el.dataset.zero ? el.dataset.zero : `${Math.round(v * 10) / 10}${el.dataset.unit ?? ''}`;
      el.parentElement.querySelector('output').textContent = text;
      el.style.setProperty('--at', `${((v - el.min) / (el.max - el.min)) * 100}%`);
    }
  }
  for (const el of document.querySelectorAll('[data-when]')) {
    el.hidden = !WHEN[el.dataset.when](s);
  }
  $('undo').disabled = !store.past.length;
  $('redo').disabled = !store.future.length;
  $('remove').disabled = selected === null;
  stage.toggleAttribute('data-photo', !!s.photo);
  $('dropPhoto').disabled = !s.photo;
  for (const b of $('busts').children) b.setAttribute('aria-pressed', !!s.photo && b.photo === s.photo);
  $('clear').disabled = !s.shapes.length;
  const clean = isClean(s);
  $('startOver').hidden = clean;
  $('openLast').hidden = !lastPicture || !clean;
  for (const b of document.querySelectorAll('[data-tiles] button')) {
    const [key, v] = Object.entries(b.patch)[0];
    b.setAttribute('aria-pressed', s[key] === v);
  }
  $('width').value = s.w;
  $('height').value = s.h;
  $('sizeButton').textContent = `${s.w} × ${s.h}`;
  for (const b of $('sizes').children) b.setAttribute('aria-pressed', b.dataset.size === `${s.w}x${s.h}`);
  for (const o of $('scale').options) o.disabled = !fitsScale(s, Number(o.value), renderer.maxSize);
  if ($('scale').selectedOptions[0]?.disabled) $('scale').value = '1';
  syncStops();
}

function syncStops() {
  const { stops, space } = store.state;
  const across = narrow.matches;
  $('bar').style.background = cssRamp(stops, space, 24, across ? '90deg' : '180deg');
  const { hue, strength } = paletteTint(stops);
  document.documentElement.style.setProperty('--h', hue);
  document.documentElement.style.setProperty('--k', strength.toFixed(2));
  const box = $('ramp');
  const knobs = box.querySelectorAll('.knob');
  for (let i = knobs.length; i < stops.length; i++) {
    const b = document.createElement('button');
    b.className = 'knob';
    b.dataset.i = i;
    box.append(b);
  }
  for (let i = stops.length; i < knobs.length; i++) knobs[i].remove();
  box.querySelectorAll('.knob').forEach((b, i) => {
    // Keep the end tabs fully inside the strip.
    const at = `calc(${stops[i].p * 100}% + ${(0.5 - stops[i].p) * 32}px)`;
    b.style.left = across ? at : '';
    b.style.top = across ? '' : at;
    b.style.background = stops[i].c;
    b.setAttribute('aria-pressed', i === stop);
    b.setAttribute('aria-label', `Colour ${i + 1}, ${stops[i].c}, at ${Math.round(stops[i].p * 100)}%. Arrow keys move it.`);
  });
  $('stopName').textContent = `Colour ${stop + 1} of ${stops.length}`;
  $('stopColor').value = stops[stop].c;
  if (document.activeElement !== $('stopHex')) $('stopHex').value = stops[stop].c;
  $('stopRemove').disabled = stops.length <= 2;
}

/** Move the selected stop, keeping the list sorted and the selection on it. */
function moveStop(p) {
  const moved = { ...store.state.stops[stop], p: Math.min(1, Math.max(0, p)) };
  const rest = store.state.stops.filter((_, i) => i !== stop);
  let at = rest.findIndex((x) => x.p > moved.p);
  if (at < 0) at = rest.length;
  // Prefer the current slot when positions tie.
  if (stop < at && rest.slice(stop, at).every((x) => x.p === moved.p)) at = stop;
  stop = at;
  store.set({ stops: [...rest.slice(0, at), moved, ...rest.slice(at)] });
}

const paintStop = (c) => ({ stops: store.state.stops.map((x, i) => (i === stop ? { ...x, c } : x)) });

function removeStop() {
  if (store.state.stops.length <= 2) return;
  store.commit({ stops: store.state.stops.filter((_, i) => i !== stop) });
}

$('ramp').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const box = $('ramp').getBoundingClientRect();
  const across = narrow.matches;
  const along = (ev) => (across ? ev.clientX - box.left : ev.clientY - box.top);
  const where = (ev) => Math.min(1, Math.max(0, (along(ev) - 16) / ((across ? box.width : box.height) - 32)));
  const knob = e.target.closest('.knob');
  if (knob) stop = Number(knob.dataset.i);
  else if (e.target === $('bar')) {
    const { stops, space } = store.state;
    if (stops.length >= LIMITS.stops) return toast(`${LIMITS.stops} colours is the limit.`);
    const p = where(e);
    const px = ramp(stops, space, 256);
    const i = Math.round(p * 255) * 4;
    let at = stops.findIndex((x) => x.p > p);
    if (at < 0) at = stops.length;
    stop = at;
    const c = rgbToHex([px[i] / 255, px[i + 1] / 255, px[i + 2] / 255]);
    store.set({ stops: [...stops.slice(0, at), { c, p }, ...stops.slice(at)] });
  } else return;
  syncStops();
  showTab('colour');
  const box2 = $('ramp');
  box2.setPointerCapture(e.pointerId);
  const from = along(e);
  let moved = false;
  const move = (ev) => {
    if (!moved && Math.abs(along(ev) - from) < 3) return;
    moved = true;
    moveStop(where(ev));
  };
  const up = () => {
    box2.removeEventListener('pointermove', move);
    box2.removeEventListener('pointerup', up);
    box2.removeEventListener('pointercancel', up);
    store.commit();
  };
  box2.addEventListener('pointermove', move);
  box2.addEventListener('pointerup', up);
  box2.addEventListener('pointercancel', up);
});
$('ramp').addEventListener('focusin', (e) => {
  if (e.target.matches('.knob')) {
    stop = Number(e.target.dataset.i);
    syncStops();
  }
});
$('ramp').addEventListener('keydown', (e) => {
  if (!e.target.matches('.knob')) return;
  const by = { ArrowLeft: -0.01, ArrowUp: -0.01, ArrowRight: 0.01, ArrowDown: 0.01 }[e.key];
  if (by) {
    e.preventDefault();
    moveStop(store.state.stops[stop].p + by * (e.shiftKey ? 5 : 1));
    store.commit();
    $('ramp').querySelectorAll('.knob')[stop].focus();
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    e.stopPropagation();
    removeStop();
  }
});
$('stopColor').addEventListener('input', (e) => store.set(paintStop(e.target.value)));
$('stopColor').addEventListener('change', () => store.commit());
$('stopHex').addEventListener('change', (e) => {
  let v = e.target.value.trim().toLowerCase().replace(/^#?/, '#');
  if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + [...v.slice(1)].map((c) => c + c).join('');
  if (/^#[0-9a-f]{6}$/.test(v)) store.commit(paintStop(v));
  else toast('Use a hex colour, like #ff8a3d.');
  e.target.value = store.state.stops[stop].c;
});
$('stopRemove').onclick = removeStop;
$('stopFlip').onclick = () => {
  stop = store.state.stops.length - 1 - stop;
  store.commit({ stops: store.state.stops.map((x) => ({ c: x.c, p: 1 - x.p })).reverse() });
};
const shuffle = () => store.commit({ stops: randomPalette(store.state.stops.length) });
$('shuffle').onclick = shuffle;
for (const { name, c } of PALETTES) {
  const b = tile('', { stops: spread(c) }, true, () => {
    stop = 0;
    store.commit({ stops: spread(c) });
  });
  b.title = name;
  b.setAttribute('aria-label', `${name} inks`);
  $('palettes').append(b);
}
for (const box of document.querySelectorAll('[data-tiles]')) {
  const key = box.dataset.tiles;
  for (const option of box.dataset.options.split(',')) {
    const [raw, label] = option.split(':');
    const value = raw === 'true' ? true : raw === 'false' ? false : raw;
    box.append(tile(label, { [key]: value }, !box.classList.contains('two'), () => {
      store.commit({ [key]: value });
      if (value === 'radial') setTool('select');
    }));
  }
}

for (const el of document.querySelectorAll('[data-key]')) {
  const read = () => ({ [el.dataset.key]: el.type === 'range' ? Number(el.value) : el.value });
  el.addEventListener('input', () => store.set(read()));
  el.addEventListener('change', () => store.commit(read()));
  if (el.type === 'range') {
    el.title = 'Double-click to reset';
    el.addEventListener('dblclick', () => store.commit({ [el.dataset.key]: defaults()[el.dataset.key] }));
  }
}

const tabs = [...document.querySelectorAll('[role="tab"]')];
function showTab(name, focus) {
  for (const t of tabs) {
    const on = t.id === `tab-${name}`;
    t.setAttribute('aria-selected', on);
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) t.focus();
  }
  drawTiles();
}
tabs.forEach((t, i) => {
  t.onclick = () => showTab(t.id.slice(4));
  t.onkeydown = (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (by) showTab(tabs[(i + by + tabs.length) % tabs.length].id.slice(4), true);
  };
});

const SIZES = [['Square', 1200, 1200], ['Portrait', 1080, 1350], ['Story', 1080, 1920], ['Wide', 1920, 1080], ['A4 print', 2480, 3508], ['A3 print', 3508, 4961]];
for (const [name, w, h] of SIZES) {
  const b = document.createElement('button');
  const i = document.createElement('i');
  const k = 40 / Math.max(w, h);
  i.style.width = `${w * k}px`;
  i.style.height = `${h * k}px`;
  b.className = 'ratio';
  b.dataset.size = `${w}x${h}`;
  b.append(i, name);
  b.onclick = () => resize(w, h);
  $('sizes').append(b);
}

function resize(w, h) {
  const s = store.state;
  const ok = (n) => Number.isFinite(n) && n >= 64 && n <= LIMITS.size;
  if (!ok(w) || !ok(h)) {
    toast(`Sizes run from 64 to ${LIMITS.size} pixels.`);
    return syncPanel();
  }
  [w, h] = [Math.round(w), Math.round(h)];
  if (w === s.w && h === s.h) return syncPanel();
  // Keep the drawing centred and in proportion. The geometric mean makes this reversible
  // and independent of whether width or height is typed first.
  const k = Math.sqrt((w / s.w) * (h / s.h));
  store.commit({
    w, h,
    shapes: s.shapes.map((x) => mapShape(x, (p, q) => [(p - s.w / 2) * k + w / 2, (q - s.h / 2) * k + h / 2])),
  });
}
$('width').onchange = () => resize(Number($('width').value), store.state.h);
$('height').onchange = () => resize(store.state.w, Number($('height').value));
$('clear').onclick = () => store.commit({ shapes: [] });

const inspire = () => {
  stop = 0;
  store.commit(surprise(store.state));
  $('hint').classList.add('gone');
};
$('surprise').onclick = inspire;
$('undo').onclick = () => store.undo();
$('redo').onclick = () => store.redo();
$('remove').onclick = removeSelected;
$('play').onclick = () => setPlaying(!playing);
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);

// ---------------------------------------------------------------- text and files in

const askText = () => {
  $('textDialog').returnValue = '';
  $('textDialog').showModal();
  $('textValue').select();
};
$('addText').onclick = askText;
$('textDialog').addEventListener('close', () => {
  const text = $('textValue').value.trim();
  if ($('textDialog').returnValue === 'add' && text) addShape(traceText(text, $('textFont').value), 0.8);
});
$('addFile').onclick = () => $('file').click();
$('open').onclick = () => $('file').click();
$('file').onchange = (e) => {
  if (e.target.files[0]) openFile(e.target.files[0], false);
  e.target.value = '';
};
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0] && !busy) openFile(e.dataTransfer.files[0]);
});

// ---------------------------------------------------------------- portraits

const BUSTS = [ // file, name, where the face sits in the photo
  ['alexander', 'Alexander the Great', [0.52, 0.42]],
  ['gallus', 'Cornelius Gallus', [0.56, 0.42]],
  ['general', 'Greek general', [0.5, 0.48]],
  ['woman', 'Head of a woman', [0.5, 0.42]],
  ['philosopher', 'Philosopher', [0.5, 0.47]],
  ['goddess', 'Goddess', [0.48, 0.45]],
];

async function addPhoto(photo, face) {
  if (!(await loadPhoto(photo))) return toast('That photo could not be read.');
  const [photoX, photoY] = face ?? [0.5, 0.45];
  setTool('select');
  $('hint').textContent = 'Drag the face to move it. Your lines run behind it.';
  $('hint').classList.remove('gone');
  store.commit({ photo, photoX, photoY, zoom: face ? zoomFor({ ...store.state, photo }, 0.62) : 100 });
}
for (const [file, name, face] of BUSTS) {
  const b = document.createElement('button');
  const img = new Image();
  img.loading = 'lazy';
  img.alt = name;
  img.src = `busts/${file}.jpg`;
  b.title = name;
  b.append(img);
  b.onclick = async () => {
    try {
      const full = new Image();
      full.src = img.src;
      await full.decode();
      b.photo ??= packPhoto(await createImageBitmap(full));
      await addPhoto(b.photo, face);
    } catch {
      toast('That bust could not be loaded.');
    }
  };
  $('busts').append(b);
}
$('addPhoto').onclick = () => showTab('photo', true);
$('pickPhoto').onclick = () => $('photoFile').click();
$('dropPhoto').onclick = () => store.commit({ photo: '' });
$('photoFile').onchange = (e) => {
  if (e.target.files[0]) openFile(e.target.files[0], true);
  e.target.value = '';
};
whenPhotoReady((photo, src) => {
  if (src !== store.state.photo) return;
  if (!photo) {
    toast('The photo in this project is damaged, so it was left out.');
    return store.commit({ photo: '' });
  }
  changed(true);
});

/** Pictures become traced lines, or a portrait when asked for or dropped on the Photo tab. */
async function openFile(file, portrait = !$('pane-photo').hidden) {
  try {
    if (file.size > 30e6) throw new Error('That file is over 30 MB.');
    if (/\.json$/i.test(file.name)) {
      let raw;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        throw new Error('That is not a project file.');
      }
      if (!Array.isArray(raw?.shapes)) throw new Error('That is not a project file.');
      store.commit(sanitize(raw));
    } else if (/svg/.test(file.type) || /\.svg$/i.test(file.name)) {
      addShape(traceSvg(await file.text()), 0.8);
    } else {
      const img = await createImageBitmap(file).catch(() => {
        throw new Error('That file is not an image, SVG or project.');
      });
      if (portrait) await addPhoto(packPhoto(img));
      else addShape(traceImage(img), 1);
      img.close();
    }
  } catch (e) {
    toast(e.message);
  }
}

// ---------------------------------------------------------------- files out

async function exporting(button, label, work) {
  if (busy) return;
  setPlaying(false);
  busy = true;
  const text = button.textContent;
  button.textContent = label;
  renderer.draft = false;
  try {
    await loadPhoto(store.state.photo);
    await work();
  } catch (e) {
    console.error(e);
    toast(e.message);
  } finally {
    busy = false;
    button.textContent = text;
    layout();
  }
}
$('png').onclick = () =>
  exporting($('png'), 'Rendering…', async () => {
    const k = Number($('scale').value);
    const s = store.state;
    download(await toPng(renderer, s, k), `whydoibother-${s.w * k}x${s.h * k}.png`);
  });
$('riso').onclick = () =>
  exporting($('riso'), 'Working…', async () => {
    const zipped = await risoZip(renderer, store.state, 1);
    download(zipped, 'whydoibother-riso.zip');
    toast('One greyscale plate per colour, plus a preview.');
  });
$('video').onclick = () => {
  const s = store.state;
  if (!s.flow && !s.wobble && !(s.sway && s.mode === 'linear')) store.commit({ flow: 1 });
  exporting($('video'), 'Recording…', async () => {
    const { blob, ext } = await recordLoop(renderer, store.state, (p) => {
      $('video').textContent = `Recording ${Math.round(p * 100)}%`;
    });
    download(blob, `whydoibother-loop.${ext}`);
  });
};
$('save').onclick = () => download(projectFile(store.state), 'whydoibother.json');
$('share').onclick = async () => {
  try {
    const url = `${location.origin}${location.pathname}#z=${await encodeLink(await lightCopy(store.state))}`;
    await navigator.clipboard.writeText(url);
    if (store.state.photo) toast('Link copied. It contains a small copy of the photo, so it is long.');
    else toast(url.length > 8000 ? 'Link copied. It is long, so some apps may cut it off.' : 'Link copied. It holds the whole project.');
  } catch {
    toast('The link could not be copied. Save the project instead.');
  }
};

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3500);
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  // A blank canvas never replaces the last picture.
  if (isBlank(store.saved)) return;
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(SAVE_KEY, serialize(store.saved));
    } catch {
      // Private mode or full storage: autosave is a convenience, not a promise.
    }
  }, 400);
}

// ---------------------------------------------------------------- keyboard

addEventListener('keydown', (e) => {
  if ($('textDialog').open || busy) return;
  const typing = e.target.matches('input[type="text"], input[type="number"], textarea');
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !typing) {
    if (key === 'z' || key === 'y') {
      e.preventDefault();
      finish(null, true);
      if (key === 'y' || e.shiftKey) store.redo();
      else store.undo();
    }
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (drag) finish(null, true);
    else select(null);
    return;
  }
  if (e.target.matches('select')) return;
  if (key === ' ') {
    if (e.target.matches('button, input')) return;
    e.preventDefault();
    return setPlaying(!playing);
  }
  if (drag) return;
  const tools = { v: 'select', d: 'draw', l: 'line', o: 'ellipse', r: 'rect' };
  if (tools[key]) setTool(tools[key]);
  else if (key === 't') {
    e.preventDefault();
    askText();
  } else if (key === 'i') $('file').click();
  else if (key === 'p') showTab('photo', true);
  else if (key === 's') inspire();
  else if (key === 'c') shuffle();
  else if (key === 'delete' || key === 'backspace') removeSelected();
});

// ---------------------------------------------------------------- start

$('canvas').addEventListener('webglcontextlost', (e) => e.preventDefault());
$('canvas').addEventListener('webglcontextrestored', () => {
  renderer.init();
  redraw();
});

async function load() {
  if (location.hash.startsWith('#z=')) {
    const link = location.hash.slice(3);
    history.replaceState(null, '', location.pathname + location.search);
    try {
      return await decodeLink(link);
    } catch {
      toast('That link is damaged or incomplete.');
    }
  }
  return defaults();
}

function readLast() {
  try {
    const saved = localStorage.getItem(SAVE_KEY);
    const s = saved && sanitize(JSON.parse(saved));
    if (s && !isBlank(s)) return s;
  } catch {
    // Nothing usable was saved.
  }
  return null;
}
$('openLast').onclick = () => {
  store.commit(lastPicture);
  $('startOver').focus({ preventScroll: true });
};
$('startOver').onclick = () => {
  const s = store.saved;
  if (!isBlank(s)) lastPicture = s;
  setPlaying(false);
  stop = 0;
  store.commit({ ...defaults(), w: s.w, h: s.h });
  setTool('draw');
  $('hint').textContent = DRAW_HINT;
  $('hint').classList.remove('gone');
  toast('Cleared. Undo brings it back.');
};

// One tooltip for the tool rail, outside it so nothing clips it.
const tip = document.createElement('div');
tip.className = 'tip';
tip.hidden = true;
document.body.append(tip);
for (const b of document.querySelectorAll('[data-tip]')) {
  const show = () => {
    const box = b.getBoundingClientRect();
    const key = document.createElement('b');
    key.textContent = b.dataset.keyHint;
    tip.replaceChildren(b.dataset.tip, key);
    tip.style.left = `${box.right + 10}px`;
    tip.style.top = `${box.top + 5}px`;
    tip.hidden = false;
  };
  b.addEventListener('pointerenter', show);
  b.addEventListener('focus', () => b.matches(':focus-visible') && show());
  for (const off of ['pointerleave', 'blur', 'click']) b.addEventListener(off, () => (tip.hidden = true));
}

narrow.addEventListener('change', syncStops);
showTab('colour');
setTool('draw');
new ResizeObserver(layout).observe(stage);
lastPicture = readLast();
const start = await load();
store.state = store.saved = start;
changed(false);
drawTiles();
addEventListener('hashchange', async () => {
  if (!location.hash.startsWith('#z=')) return;
  const s = await load();
  if (!isBlank(s)) store.commit(s);
});
