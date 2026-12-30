// Files out: PNG, riso plates (zipped), looping video, project files.
import { serialize } from './state.js';

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/** Largest whole-number-ish scale the GPU can draw in one go. */
export const fitsScale = (state, scale, max) => Math.max(state.w, state.h) * scale <= max;

export function toPng(renderer, state, scale, options) {
  renderer.render(state, Math.round(state.w * scale), Math.round(state.h * scale), options);
  return new Promise((resolve, reject) =>
    // toBlob snapshots the canvas immediately, so the caller may redraw right after.
    renderer.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The image was too large to export.'))), 'image/png'),
  );
}

export async function risoZip(renderer, state, scale) {
  const clean = { ...state, shift: 0 };
  const files = [];
  for (let i = 0; i < state.stops.length; i++) {
    const blob = await toPng(renderer, clean, scale, { plate: i });
    files.push([`plate-${i + 1}-${state.stops[i].c.slice(1)}.png`, new Uint8Array(await blob.arrayBuffer())]);
  }
  const preview = await toPng(renderer, { ...clean, overprint: true }, scale);
  files.push(['preview.png', new Uint8Array(await preview.arrayBuffer())]);
  return new Blob([zip(files)], { type: 'application/zip' });
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal uncompressed ZIP writer (PNGs are already compressed). */
export function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const record = (sig, fields) => {
    const size = fields.reduce((n, [bytes]) => n + bytes, 4);
    const view = new DataView(new ArrayBuffer(size));
    view.setUint32(0, sig, true);
    let at = 4;
    for (const [bytes, value] of fields) {
      if (bytes === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
      at += bytes;
    }
    return new Uint8Array(view.buffer);
  };
  for (const [name, data] of files) {
    const id = new TextEncoder().encode(name);
    // version, flags, method, time, date (1980-01-01), crc, sizes, name length, extra length
    const common = [[2, 20], [2, 0], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, id.length], [2, 0]];
    const local = record(0x04034b50, common);
    parts.push(local, id, data);
    central.push(record(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), id);
    offset += local.length + id.length + data.length;
  }
  const dir = central.reduce((n, b) => n + b.length, 0);
  const end = record(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, dir], [4, offset], [2, 0]]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

export const videoType = () =>
  ['video/mp4;codecs=avc1.640028', 'video/webm;codecs=vp9', 'video/webm'].find(
    (t) => globalThis.MediaRecorder?.isTypeSupported(t),
  );

/** Record exactly one loop in real time. */
export async function recordLoop(renderer, state, onProgress) {
  const type = videoType();
  if (!type) throw new Error('This browser cannot record video.');
  const k = Math.min(1, 1920 / Math.max(state.w, state.h));
  const even = (n) => Math.max(2, Math.round((n * k) / 2) * 2);
  const [w, h] = [even(state.w), even(state.h)];
  renderer.render(state, w, h, { phase: 0 });
  const stream = renderer.canvas.captureStream(60);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 24e6 });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = () => reject(new Error('Recording failed.'));
  });
  recorder.start();
  const start = performance.now();
  await new Promise((resolve) => {
    const tick = (now) => {
      const phase = Math.max(0, now - start) / (state.secs * 1000);
      if (phase >= 1) return resolve();
      renderer.render(state, w, h, { phase });
      onProgress(phase);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  recorder.stop();
  await done;
  stream.getTracks().forEach((t) => t.stop());
  return { blob: new Blob(chunks, { type: type.split(';')[0] }), ext: type.startsWith('video/mp4') ? 'mp4' : 'webm' };
}

export const projectFile = (state) => new Blob([serialize(state)], { type: 'application/json' });
