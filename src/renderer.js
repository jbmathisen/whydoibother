// WebGL2 renderer. The CPU finds where lines cut each scanline; the shader does the rest.
import { buildCrossings, scanFrame, scenePolylines } from './geometry.js';
import { hexToRgb, ramp } from './color.js';
import { portraitFor } from './portrait.js';

const VERT = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uCross;   // row: [count, passed], then [v, dv/du]...
uniform sampler2D uFormCross; // the same for the portrait's own lines
uniform sampler2D uRamp;
// Portraits, see tone.js. uForm holds height (r) and subject mask (g).
uniform sampler2D uForm;
uniform int uFormMode;      // 0 off, 1 lines, 2 planes, 3 contours, 4 flat
uniform float uLevels, uShade, uBackdrop;
uniform bool uPlain;        // backdrop is one ink instead of the drawing
uniform float uMean[17];    // ramp exponent centre that gives each brightness, dark to light
uniform vec2 uDoc;          // document size
uniform float uPx;          // document units per output pixel
uniform float uOutH;
uniform bool uRadial;
uniform vec4 uAxes;         // linear: across.xy, along.xy   radial: centre.xy
uniform vec4 uScan;         // u0, uLen, v0, v1
uniform int uRows;
uniform bool uMirror;
uniform float uRepeats, uSteps, uBias, uGrain, uGrainSize, uFlow;
uniform bool uInk;
uniform int uCount;
uniform vec3 uInks[8];
uniform float uPos[8];
uniform vec3 uPaper;
uniform float uShift;
uniform int uPlate;         // -1 for the picture, otherwise one ink as greyscale
out vec4 outColor;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float meanFor(float bright, float strength) {
  float x = clamp(bright, 0.0, 1.0) * 16.0;
  int i = min(int(x), 15);
  return mix(0.5, mix(uMean[i], uMean[i + 1], x - float(i)), strength);
}

// Bicubic read: keeps edges round when a small form fills a large print.
vec2 smoothForm(vec2 uv) {
  vec2 size = vec2(textureSize(uForm, 0));
  vec2 x = uv * size - 0.5;
  vec2 f = fract(x);
  x -= f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 g0 = w0 + w1;
  vec2 g1 = 1.0 - g0;
  vec2 a = (x - 0.5 + w1 / g0) / size;
  vec2 b = (x + 1.5 + w3 / g1) / size;
  return mix(
    mix(texture(uForm, b).rg, texture(uForm, vec2(a.x, b.y)).rg, g0.x),
    mix(texture(uForm, vec2(b.x, a.y)).rg, texture(uForm, a).rg, g0.x), g0.y);
}

float bend(float t, float m) {
  return pow(clamp(t, 0.0, 1.0), 1.0 / clamp(m, 0.02, 0.98) - 1.0);
}

float finish(float t, float noise) {
  t = clamp(t + noise * uGrain, 0.0, 1.0);
  if (uSteps > 1.0) t = min(floor(t * uSteps), uSteps - 1.0) / (uSteps - 1.0);
  return t;
}

// Contours and flat shapes come from the photo's own form; no scanning involved.
float formTone(float height, float noise) {
  float x = clamp(height, 0.0, 0.9999) * uLevels;
  if (uFormMode == 4) {
    float k = floor(x) / max(uLevels - 1.0, 1.0);
    return finish(uMean[16] >= uMean[0] ? k : 1.0 - k, noise);
  }
  // Moving by two levels per loop keeps folds in step, so the loop has no jump.
  float shift = 2.0 * uFlow;
  x -= shift;
  float k = floor(x);
  float t = pow(x - k, uBias) * uRepeats;
  float band = min(floor(t), uRepeats - 1.0);
  t -= band;
  if (uMirror && mod(k * uRepeats + band, 2.0) > 0.5) t = 1.0 - t;
  return finish(bend(t, meanFor((k + 0.5 + shift) / uLevels, uShade)), noise);
}

// Position between the two lines around a point, 0..1.
float scan(sampler2D cross, vec2 p) {
  float u, v;
  if (uRadial) {
    vec2 r = p - uAxes.xy;
    v = length(r);
    u = v > 0.0 ? atan(r.y, r.x) : 0.0;
    if (u < 0.0) u += uScan.y;
  } else {
    u = dot(p, uAxes.xy);
    v = dot(p, uAxes.zw);
  }
  float du = uScan.y / float(uRows);
  int row = clamp(int(floor((u - uScan.x) / du)), 0, uRows - 1);
  float off = u - (uScan.x + (float(row) + 0.5) * du);

  int lo = 0;
  vec2 head = texelFetch(cross, ivec2(0, row), 0).rg;
  int hi = int(head.x);
  int n = hi;
  while (lo < hi) {
    int mid = (lo + hi) >> 1;
    vec2 c = texelFetch(cross, ivec2(mid + 1, row), 0).rg;
    if (c.x + c.y * off <= v) lo = mid + 1; else hi = mid;
  }
  float a = uScan.z, b = uScan.w;
  if (lo > 0) { vec2 c = texelFetch(cross, ivec2(lo, row), 0).rg; a = c.x + c.y * off; }
  if (lo < n) { vec2 c = texelFetch(cross, ivec2(lo + 1, row), 0).rg; b = c.x + c.y * off; }

  float t = clamp((v - a) / max(b - a, 1e-4), 0.0, 1.0);
  t = pow(t, uBias) * uRepeats;
  float band = min(floor(t), uRepeats - 1.0);
  t -= band;
  if (uMirror && (lo + int(head.y) + int(band)) % 2 == 1) t = 1.0 - t;
  return t;
}

// Position in the ramp for a point measured from the document centre.
float tone(vec2 p, float noise) {
  float t;
  if (uFormMode == 0) t = scan(uCross, p);
  else {
    vec2 uv = p / uDoc + 0.5;
    vec2 form = uFormMode >= 3 ? smoothForm(uv) : texture(uForm, uv).rg;
    if (form.g < 0.5) {
      if (uPlain) return finish(uBackdrop, noise);
      // Halfway leaves the drawing as it is; either side darkens or lightens it.
      t = bend(scan(uCross, p), meanFor(uBackdrop, abs(uBackdrop - 0.5) * 2.0));
    } else if (uFormMode >= 3) return formTone(form.r, noise);
    else {
      float bright = uFormMode == 1 ? form.r : (floor(form.r * uLevels) + 0.5) / uLevels;
      t = bend(scan(uFormCross, p), meanFor(bright, uShade));
    }
  }
  t = clamp(t + noise * uGrain, 0.0, 1.0);
  if (uFlow > 0.0) t = 1.0 - abs(1.0 - mod(t + 2.0 * uFlow, 2.0));
  if (uSteps > 1.0) t = min(floor(t * uSteps), uSteps - 1.0) / (uSteps - 1.0);
  return t;
}

float coverage(int i, float t) {
  if (t <= uPos[0]) return i == 0 ? 1.0 : 0.0;
  if (t >= uPos[uCount - 1]) return i == uCount - 1 ? 1.0 : 0.0;
  if (i > 0 && t < uPos[i]) return clamp((t - uPos[i - 1]) / max(uPos[i] - uPos[i - 1], 1e-5), 0.0, 1.0);
  if (i < uCount - 1 && t >= uPos[i]) return clamp(1.0 - (t - uPos[i]) / max(uPos[i + 1] - uPos[i], 1e-5), 0.0, 1.0);
  return 0.0;
}

vec3 shade(vec2 p, float noise) {
  if (!uInk && uPlate < 0) return texture(uRamp, vec2((tone(p, noise) * 1023.0 + 0.5) / 1024.0, 0.5)).rgb;
  float t = tone(p, noise);
  if (uPlate >= 0) return vec3(1.0 - coverage(uPlate, t));
  vec3 col = uPaper;
  for (int i = 0; i < uCount; i++) {
    if (uShift > 0.0 && i > 0) {
      float a = float(i) * 2.4 + 0.5;
      t = tone(p + uShift * vec2(cos(a), sin(a)), noise);
    }
    col *= mix(vec3(1.0), uInks[i], coverage(i, t));
  }
  return col;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uOutH - gl_FragCoord.y);
  vec2 cell = floor(px * uPx / uGrainSize);
  float noise = hash(cell + 0.5) + hash(cell + 71.5) - 1.0;
  vec3 c = vec3(0.0);
  // Four rotated-grid samples give clean edges at any angle.
  const vec2 s[4] = vec2[4](vec2(0.125, 0.375), vec2(-0.375, 0.125), vec2(0.375, -0.125), vec2(-0.125, -0.375));
  for (int i = 0; i < 4; i++) c += shade((px + s[i]) * uPx - uDoc * 0.5, noise);
  // Sub-visible dither hides 8-bit banding in long, slow ramps.
  outColor = vec4(c * 0.25 + (hash(px) - 0.5) / 255.0, 1.0);
}`;

const UNIFORMS = [
  'uCross', 'uRamp', 'uDoc', 'uPx', 'uOutH', 'uRadial', 'uAxes', 'uScan', 'uRows', 'uMirror', 'uRepeats', 'uSteps',
  'uBias', 'uGrain', 'uGrainSize', 'uFlow', 'uInk', 'uCount', 'uInks', 'uPos', 'uPaper', 'uShift', 'uPlate',
  'uFormCross', 'uPlain', 'uForm', 'uFormMode', 'uLevels', 'uShade', 'uBackdrop', 'uMean',
];

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.draft = false;
    this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!this.gl) throw new Error('WebGL2 is not available.');
    this.init();
  }

  init() {
    const gl = this.gl;
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(gl.getShaderInfoLog(shader));
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);
    this.u = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(program, n)]));
    gl.bindVertexArray(gl.createVertexArray());
    const texture = (unit, filter) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [k, v] of [
        [gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    };
    texture(0, gl.NEAREST);
    texture(1, gl.LINEAR);
    texture(3, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, 1, 1, 0, gl.RG, gl.FLOAT, new Float32Array(2));
    gl.uniform1i(this.u.uFormCross, 3);
    texture(2, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, 1, 1, 0, gl.RG, gl.FLOAT, new Float32Array(2));
    gl.uniform1i(this.u.uForm, 2);
    this.form = null;
    gl.uniform1i(this.u.uCross, 0);
    gl.uniform1i(this.u.uRamp, 1);
    this.maxSize = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    this.rampStops = null;
  }

  /**
   * Draw state at width x height output pixels. phase runs 0..1 over one loop.
   * draft: a quicker reading of the photo, for tiles and while dragging.
   */
  render(state, width, height, { phase = 0, plate = -1, draft = this.draft } = {}) {
    const { gl, u, canvas } = this;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);

    const angle = state.angle + state.sway * Math.sin(phase * Math.PI * 2);
    const frame = scanFrame(state, angle);
    const px = state.w / width;
    const ideal = frame.radial ? (frame.v1 * Math.PI * 2) / px : frame.uLen / px;
    const rows = Math.max(16, Math.min(this.maxSize, frame.radial ? 4096 : 8192, Math.ceil(ideal)));
    const portrait = portraitFor(state, draft);
    const cut = (unit, scene, reuse) => {
      const cross = buildCrossings(scenePolylines(scene, phase), frame, rows, reuse);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, cross.cols, rows, 0, gl.RG, gl.FLOAT, cross.data);
      return cross;
    };
    this.cross = cut(0, state, this.cross);
    if (portrait?.shapes.length) this.formCross = cut(3, { ...state, shapes: portrait.shapes, sym: 'none' }, this.formCross);

    if (this.rampStops !== state.stops || this.rampSpace !== state.space) {
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1024, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ramp(state.stops, state.space));
      this.rampStops = state.stops;
      this.rampSpace = state.space;
    }

    gl.uniform1i(u.uFormMode, portrait ? portrait.mode : 0);
    if (portrait) {
      const { form } = portrait;
      if (this.form !== form) {
        gl.activeTexture(gl.TEXTURE2);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, form.w, form.h, 0, gl.RG, gl.FLOAT, form.data);
        this.form = form;
      }
      gl.uniform1f(u.uLevels, portrait.levels);
      gl.uniform1f(u.uShade, portrait.shade);
      gl.uniform1f(u.uBackdrop, portrait.backdrop);
      gl.uniform1i(u.uPlain, portrait.plain);
      gl.uniform1fv(u.uMean, portrait.means);
    }

    gl.uniform2f(u.uDoc, state.w, state.h);
    gl.uniform1f(u.uPx, px);
    gl.uniform1f(u.uOutH, height);
    gl.uniform1i(u.uRadial, frame.radial);
    if (frame.radial) gl.uniform4f(u.uAxes, frame.cx, frame.cy, 0, 0);
    else gl.uniform4f(u.uAxes, frame.px, frame.py, frame.dx, frame.dy);
    gl.uniform4f(u.uScan, frame.u0, frame.uLen, frame.v0, frame.v1);
    gl.uniform1i(u.uRows, rows);
    gl.uniform1i(u.uMirror, state.fold === 'mirror');
    gl.uniform1f(u.uRepeats, state.repeats);
    gl.uniform1f(u.uSteps, state.steps);
    gl.uniform1f(u.uBias, 2 ** (state.bias / 50));
    gl.uniform1f(u.uGrain, (state.grain / 100) * 0.6);
    gl.uniform1f(u.uGrainSize, state.grainSize);
    gl.uniform1f(u.uFlow, (phase * state.flow) % 1);
    gl.uniform1i(u.uInk, state.overprint);
    gl.uniform1i(u.uCount, state.stops.length);
    const inks = new Float32Array(24);
    const pos = new Float32Array(8);
    state.stops.forEach((s, i) => {
      inks.set(hexToRgb(s.c), i * 3);
      pos[i] = s.p;
    });
    gl.uniform3fv(u.uInks, inks);
    gl.uniform1fv(u.uPos, pos);
    gl.uniform3fv(u.uPaper, hexToRgb(state.paper));
    gl.uniform1f(u.uShift, state.shift);
    gl.uniform1i(u.uPlate, plate);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
