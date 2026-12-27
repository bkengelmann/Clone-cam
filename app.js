/* Doppel: clone camera.
   1. Grab the empty room (the "plate").  2. Shoot takes of yourself in different spots.
   3. Each take is cut out where it differs from the plate, and the takes are layered over it.
   Cutting runs on a small grid (256 px on the long side) on the CPU: difference, clean-up, fill holes,
   grow, soften. The soft mask is uploaded as a texture, so edges stay smooth at full size.
   Video takes play together, kept in step by one clock; export records the canvas in real time. */
(() => {
'use strict';
const VERSION = 'v1.0.0';
const $ = id => document.getElementById(id);
const MG = 256;              // mask grid, long side
const MAX_TAKES = 6;
const VIDEO_MAX = 30;        // seconds per video take
const THR = p => 0.20 - p * 0.016;     // sensitivity 1..10 -> difference threshold 0.184..0.04
const ONE = [1, 1, 1];

// ---------- state ----------
const P = { mode: 'photo', W: 0, H: 0, mirror: false, matchLight: true, plate: null, takes: [] };
const S = {
  screen: 'home', view: 'shoot', facing: 'environment', stream: null, hasAudio: false,
  timer: +(localStorage.getItem('doppel.timer') || 5), ghost: +(localStorage.getItem('doppel.ghost') || 70),
  hear: false, sel: -1, brush: 'off', size: 16, showCut: true,
  mw: 0, mh: 0, plateSmall: null, counting: false, countTimer: null,
  recorder: null, recording: false, recStart: 0, replace: -1,
  t0: 0, T: 0, playing: false, dur: 0, moved: false, frames: 0,
  exporting: false, exportCancel: false, loop: 0, audio: null,
};
const video = $('cam');
const canvas = $('gl');

// ---------- small helpers ----------
let toastTimer;
function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms || 2800); }
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function waitFor(el, ev, ms) {
  return new Promise((res, rej) => {
    if (ev === 'loadeddata' && el.readyState >= 2) return res();
    const to = setTimeout(() => { el.removeEventListener(ev, h); rej(new Error('timeout ' + ev)); }, ms);
    const h = () => { clearTimeout(to); el.removeEventListener(ev, h); res(); };
    el.addEventListener(ev, h);
  });
}
const plateStep = () => !P.plate && !P.takes.length && !S.noPlate && S.replace < 0;
const overlays = () => P.plate ? P.takes : P.takes.slice(1);
const baseLayer = () => P.plate || P.takes[0] || null;

// ---------- WebGL ----------
const gl = canvas.getContext('webgl', { premultipliedAlpha: false, alpha: false, antialias: false, preserveDrawingBuffer: true });
const VS = `attribute vec2 p; varying vec2 v; void main(){ v = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }`;
const FS = `precision mediump float; varying vec2 v;
uniform sampler2D t, m; uniform vec2 sh; uniform vec3 gain; uniform float alpha, useMask, flip; uniform vec4 tint;
void main(){
  vec2 uv = v; if (flip > 0.5) uv.x = 1. - uv.x;
  vec2 su = uv + sh;
  float a = alpha;
  if (useMask > 0.5) {
    a *= texture2D(m, uv).r;
    if (su.x < 0. || su.y < 0. || su.x > 1. || su.y > 1.) a = 0.;
  }
  if (tint.a > 0.) { gl_FragColor = vec4(tint.rgb, a * tint.a); return; }
  gl_FragColor = vec4(texture2D(t, su).rgb * gain, a);
}`;
let prog, U = {}, whiteTex;
function initGL() {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  gl.useProgram(prog);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  ['t', 'm', 'sh', 'gain', 'alpha', 'useMask', 'flip', 'tint'].forEach(n => U[n] = gl.getUniformLocation(prog, n));
  gl.uniform1i(U.t, 0); gl.uniform1i(U.m, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  whiteTex = newTex(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, new Uint8Array([255]));
}
function newTex() {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function uploadSource(tex, src) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src); }
function uploadMask(L) {
  if (!L.maskTex) L.maskTex = newTex();
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, L.maskTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, S.mw, S.mh, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, L.mask);
}
function drawQuad(tex, maskTex, o) {
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex || whiteTex);
  gl.uniform2f(U.sh, o.sh ? o.sh[0] : 0, o.sh ? o.sh[1] : 0);
  const g = o.gain || ONE; gl.uniform3f(U.gain, g[0], g[1], g[2]);
  gl.uniform1f(U.alpha, o.alpha ?? 1); gl.uniform1f(U.useMask, maskTex ? 1 : 0);
  gl.uniform1f(U.flip, o.flip ? 1 : 0);
  const t = o.tint || [0, 0, 0, 0]; gl.uniform4f(U.tint, t[0], t[1], t[2], t[3]);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
// shift is stored in grid pixels (x right, y down); uv has y up
const shUV = L => [L.shift[0] / S.mw, -L.shift[1] / S.mh];
const gainOf = L => P.matchLight ? L.gain : ONE;

// ---------- the small grid ----------
const small = document.createElement('canvas');
const sctx = small.getContext('2d', { willReadFrequently: true });
sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
function setGrid(W, H) {
  const k = MG / Math.max(W, H);
  S.mw = Math.max(16, Math.round(W * k)); S.mh = Math.max(16, Math.round(H * k));
  small.width = S.mw; small.height = S.mh; sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
  const n = S.mw * S.mh;
  S.bufD = new Float32Array(n); S.bufF = new Float32Array(n); S.bufT = new Float32Array(n);
  S.bufB = new Uint8Array(n); S.bufB2 = new Uint8Array(n); S.bufQ = new Int32Array(n); S.bufL = new Int32Array(n);
}
function readSmall(src, shift) {
  sctx.clearRect(0, 0, S.mw, S.mh);
  const dx = shift ? shift[0] : 0, dy = shift ? shift[1] : 0;
  sctx.drawImage(src, -dx, -dy, S.mw, S.mh);
  return sctx.getImageData(0, 0, S.mw, S.mh).data;
}
function grayOf(px) { const n = px.length / 4, g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]; return g; }

// translation between two gray grids: how far `b` must be sampled off to line up with `a`.
// Works on high-passed copies (gray minus its local average), so a change in light doesn't fool it.
function highpass(g) {
  const f = Float32Array.from(g), t = S.bufF; S.bufF = f; boxBlur(f, 4); S.bufF = t;
  const o = new Float32Array(g.length); for (let i = 0; i < g.length; i++) o[i] = g[i] - f[i]; return o;
}
function estimateShift(a0, b0, fine) {
  const a = highpass(a0), b = highpass(b0);
  const w = S.mw, h = S.mh, R = 10, m = 12;
  const cost = (dx, dy) => {
    let s = 0, n = 0;
    for (let y = m; y < h - m; y++) {
      const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let x = m; x < w - m; x++) {
        const xx = x + dx; if (xx < 0 || xx >= w) continue;
        const d = Math.abs(a[y * w + x] - b[yy * w + xx]); s += d < 30 ? d : 30; n++;
      }
    }
    return n ? s / n : 1e9;
  };
  let best = [0, 0], bc = cost(0, 0); const c0 = bc;
  for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) { const c = cost(dx, dy); if (c < bc) { bc = c; best = [dx, dy]; } }
  const [bx, by] = best;
  for (let dy = by - 1; dy <= by + 1; dy++) for (let dx = bx - 1; dx <= bx + 1; dx++) { const c = cost(dx, dy); if (c < bc) { bc = c; best = [dx, dy]; } }
  const [x, y] = best;
  const sub = (cm, cc, cp) => { const d = cm - 2 * cc + cp; return d > 1e-6 ? clamp(0.5 * (cm - cp) / d, -0.5, 0.5) : 0; };
  let sx = x + sub(cost(x - 1, y), bc, cost(x + 1, y)), sy = y + sub(cost(x, y - 1), bc, cost(x, y + 1));
  if (fine) {
    // quarter-pixel search with bilinear sampling around the best whole-pixel shift
    const costF = (dx, dy) => {
      let s = 0, n = 0; const ix = Math.floor(dx), iy = Math.floor(dy), fx = dx - ix, fy = dy - iy;
      for (let yy = m; yy < h - m; yy++) {
        const y0 = yy + iy; if (y0 < 0 || y0 + 1 >= h) continue;
        for (let xx = m; xx < w - m; xx++) {
          const x0 = xx + ix; if (x0 < 0 || x0 + 1 >= w) continue;
          const i = y0 * w + x0;
          const v = (b[i] * (1 - fx) + b[i + 1] * fx) * (1 - fy) + (b[i + w] * (1 - fx) + b[i + w + 1] * fx) * fy;
          const d = Math.abs(a[yy * w + xx] - v); s += d < 30 ? d : 30; n++;
        }
      }
      return n ? s / n : 1e9;
    };
    let fb = costF(x, y), fbest = [x, y];
    for (let qy = -4; qy <= 4; qy++) for (let qx = -4; qx <= 4; qx++) { const c = costF(x + qx / 4, y + qy / 4); if (c < fb) { fb = c; fbest = [x + qx / 4, y + qy / 4]; } }
    [sx, sy] = fbest; bc = Math.min(bc, fb);
  }
  if (Math.hypot(sx, sy) < 0.35 || c0 - bc < 0.02 * c0) return { shift: [0, 0], err: c0 };   // no real gain: keep it put
  return { shift: [sx, sy], err: bc };
}
// binary morphology on the grid (separable, sliding window)
function morph(b, r, dilate) {
  if (r <= 0) return;
  const w = S.mw, h = S.mh, t = S.bufB2;
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    for (let x = -r; x < r; x++) s += x < 0 ? (dilate ? 0 : 1) : b[o + x];
    for (let x = 0; x < w; x++) {
      const xa = x + r; s += xa < w ? b[o + xa] : (dilate ? 0 : 1);
      t[o + x] = dilate ? (s > 0 ? 1 : 0) : (s === 2 * r + 1 ? 1 : 0);
      const xr = x - r; s -= xr >= 0 ? b[o + xr] : (dilate ? 0 : 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y < r; y++) s += y < 0 ? (dilate ? 0 : 1) : t[y * w + x];
    for (let y = 0; y < h; y++) {
      const ya = y + r; s += ya < h ? t[ya * w + x] : (dilate ? 0 : 1);
      b[y * w + x] = dilate ? (s > 0 ? 1 : 0) : (s === 2 * r + 1 ? 1 : 0);
      const yr = y - r; s -= yr >= 0 ? t[yr * w + x] : (dilate ? 0 : 1);
    }
  }
}
function boxBlur(f, r) {
  if (r <= 0) return;
  const w = S.mw, h = S.mh, t = S.bufT, k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    for (let x = -r; x < r; x++) s += f[o + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) { s += f[o + Math.min(x + r, w - 1)]; t[o + x] = s * k; s -= f[o + Math.max(x - r, 0)]; }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y < r; y++) s += t[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) { s += t[Math.min(y + r, h - 1) * w + x]; f[y * w + x] = s * k; s -= t[Math.max(y - r, 0) * w + x]; }
  }
}
// fill holes (zeros not reachable from the border) and drop small specks
function fillAndClean(b) {
  const w = S.mw, h = S.mh, n = w * h, q = S.bufQ, lab = S.bufL;
  lab.fill(0);
  // zeros connected to the border = real background
  let qh = 0, qt = 0;
  const push = i => { if (!b[i] && !lab[i]) { lab[i] = 1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (qh < qt) { const i = q[qh++], x = i % w; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < n - w) push(i + w); }
  for (let i = 0; i < n; i++) if (!b[i] && !lab[i]) b[i] = 1;
  // components of ones smaller than 0.25% of the frame are noise
  const minA = Math.max(6, Math.round(n * 0.0025));
  lab.fill(0);
  for (let s = 0; s < n; s++) {
    if (!b[s] || lab[s]) continue;
    qh = 0; qt = 0; q[qt++] = s; lab[s] = 1;
    while (qh < qt) {
      const i = q[qh++], x = i % w;
      if (x > 0 && b[i - 1] && !lab[i - 1]) { lab[i - 1] = 1; q[qt++] = i - 1; }
      if (x < w - 1 && b[i + 1] && !lab[i + 1]) { lab[i + 1] = 1; q[qt++] = i + 1; }
      if (i >= w && b[i - w] && !lab[i - w]) { lab[i - w] = 1; q[qt++] = i - w; }
      if (i < n - w && b[i + w] && !lab[i + w]) { lab[i + w] = 1; q[qt++] = i + w; }
    }
    if (qt < minA) for (let k = 0; k < qt; k++) b[q[k]] = 0;
  }
}
// difference against the plate -> soft key in S.bufF (0..1). `px` is the aligned take on the grid.
function autoKey(L, px, gain) {
  const n = S.mw * S.mh, pl = S.plateSmall, d = S.bufD, b = S.bufB, f = S.bufF, g = gain || ONE;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    if (px[j + 3] < 200) { d[i] = 0; continue; }
    const dr = Math.abs(px[j] * g[0] - pl[j]), dg = Math.abs(px[j + 1] * g[1] - pl[j + 1]), db = Math.abs(px[j + 2] * g[2] - pl[j + 2]);
    d[i] = (0.6 * Math.max(dr, dg, db) + 0.4 * (dr + dg + db) / 3) / 255;
  }
  boxBlur(d, 1);
  const thr = THR(L.thr);
  for (let i = 0; i < n; i++) b[i] = d[i] > thr ? 1 : 0;
  morph(b, 1, false); morph(b, 1, true);     // open: drop specks
  morph(b, 3, true); morph(b, 3, false);     // close: join gaps
  fillAndClean(b);
  morph(b, L.grow, true);
  for (let i = 0; i < n; i++) f[i] = b[i];
  boxBlur(f, L.soft); boxBlur(f, Math.ceil(L.soft / 2));
  return f;
}
function lightGain(px, key) {
  const n = S.mw * S.mh, pl = S.plateSmall; let a = [0, 0, 0], c = [0, 0, 0], k = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4; if (px[j + 3] < 200 || key[i] > 0.02) continue;
    for (let ch = 0; ch < 3; ch++) { a[ch] += pl[j + ch]; c[ch] += px[j + ch]; } k++;
  }
  if (k < n * 0.15) return [1, 1, 1];
  return [0, 1, 2].map(ch => c[ch] > 1 ? clamp(a[ch] / c[ch], 0.7, 1.45) : 1);
}
// final mask: auto key blended with the brush (paint: +1 keep, -1 remove, 0 = auto)
function buildMask(L, px) {
  const n = S.mw * S.mh;
  if (!L.mask || L.mask.length !== n) L.mask = new Uint8Array(n);
  const useAuto = L.auto && !!P.plate && px;
  const key = useAuto ? autoKey(L, px, gainOf(L)) : null;
  const p = L.paint;
  for (let i = 0; i < n; i++) {
    const k = key ? key[i] : 0, v = p[i];
    const m = k * (1 - Math.abs(v)) + (v > 0 ? v : 0);
    L.mask[i] = clamp(m, 0, 1) * 255 + 0.5;
  }
  uploadMask(L);
}
// first look at a new source: alignment, light match, mask
function analyse(L, src) {
  if (!P.plate || L === P.plate) { L.shift = L.shift || [0, 0]; L.gain = L.gain || [1, 1, 1]; buildMask(L, null); return; }
  const raw = readSmall(src, null);
  const est = estimateShift(S.plateGray || grayOf(S.plateSmall), grayOf(raw), true);
  L.shift = est.shift;
  const px = readSmall(src, L.shift);
  const k0 = autoKey(L, px, ONE).slice();
  L.gain = lightGain(px, k0);
  buildMask(L, px);
}
function refreshPlate() {
  if (!P.plate) { S.plateSmall = null; return; }
  S.plateSmall = new Uint8ClampedArray(readSmall(P.plate.src, null));
  S.plateGray = grayOf(S.plateSmall);
}
function reanalyseAll() {
  refreshPlate();
  for (const L of P.takes) { if (L.kind === 'image') analyse(L, L.src); else if (L.ready) { L.needFirst = true; } }
  for (const L of P.takes) if (L.kind === 'video' && L.ready) firstFrameAnalyse(L);
}

// ---------- layers ----------
function newLayer(kind) {
  return { kind, id: Math.random().toString(36).slice(2, 9), blob: null, url: null, src: null, tex: newTex(), maskTex: null, mask: null,
    shift: [0, 0], gain: [1, 1, 1], auto: true, thr: 5, grow: 2, soft: 3, delay: 0, sound: true, dur: 0,
    paint: new Float32Array(S.mw * S.mh), undo: [], ready: false, thumb: null };
}
function imageLayerFromCanvas(c) {
  const L = newLayer('image'); L.src = c; uploadSource(L.tex, c); L.ready = true;
  L.thumb = thumbOf(c);
  return L;
}
function thumbOf(src) {
  const t = document.createElement('canvas'), k = 96 / Math.max(P.W, P.H);
  t.width = Math.round(P.W * k); t.height = Math.round(P.H * k);
  t.getContext('2d').drawImage(src, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.7);
}
async function videoLayerFromBlob(blob, dur) {
  const L = newLayer('video'); L.blob = blob; L.dur = dur; L.url = URL.createObjectURL(blob);
  const v = document.createElement('video'); v.playsInline = true; v.muted = true; v.preload = 'auto'; v.setAttribute('playsinline', ''); v.src = L.url;
  L.src = v; $('pool').appendChild(v);
  try { await waitFor(v, 'loadeddata', 15000); } catch (e) { console.warn(e); }
  try { v.currentTime = 0.001; await waitFor(v, 'seeked', 4000); } catch (e) { /* ok */ }
  if (!L.dur || !isFinite(L.dur)) L.dur = isFinite(v.duration) ? v.duration : 1;
  L.ready = v.readyState >= 2;
  if (L.ready) { uploadSource(L.tex, v); L.thumb = thumbOf(v); firstFrameAnalyse(L); }
  return L;
}
function firstFrameAnalyse(L) { analyse(L, L.src); L.needFirst = false; }
function grabCanvas() {
  const c = document.createElement('canvas'); c.width = P.W; c.height = P.H;
  c.getContext('2d').drawImage(video, 0, 0, P.W, P.H); return c;
}

// ---------- persistence (IndexedDB, one shot at a time) ----------
const DB = { db: null };
function openDB() {
  return new Promise(res => {
    if (!window.indexedDB) return res(null);
    const r = indexedDB.open('doppel', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('shot');
    r.onsuccess = () => { DB.db = r.result; res(DB.db); }; r.onerror = () => res(null);
  });
}
function dbGet(k) { return new Promise(res => { if (!DB.db) return res(null); const r = DB.db.transaction('shot').objectStore('shot').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); }); }
function dbPut(k, v) { return new Promise(res => { if (!DB.db) return res(); const tx = DB.db.transaction('shot', 'readwrite'); tx.objectStore('shot').put(v, k); tx.oncomplete = res; tx.onerror = res; }); }
function dbDel(k) { return new Promise(res => { if (!DB.db) return res(); const tx = DB.db.transaction('shot', 'readwrite'); tx.objectStore('shot').delete(k); tx.oncomplete = res; tx.onerror = res; }); }
const blobOf = c => new Promise(res => c.toBlob(b => res(b), 'image/jpeg', 0.93));
let saveTimer;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 500); }
async function saveNow() {
  if (!P.W) return;
  const rec = async L => {
    if (!L) return null;
    if (L.kind === 'image' && !L.blob) L.blob = await blobOf(L.src);
    return { kind: L.kind, blob: L.blob, dur: L.dur, shift: L.shift, gain: L.gain, auto: L.auto, thr: L.thr, grow: L.grow, soft: L.soft, delay: L.delay, sound: L.sound, paint: L.paint.buffer.slice(0) };
  };
  const data = { v: 1, mode: P.mode, W: P.W, H: P.H, mirror: P.mirror, matchLight: P.matchLight, plate: await rec(P.plate), takes: [] };
  for (const L of P.takes) data.takes.push(await rec(L));
  await dbPut('current', data);
  S.saved = { mode: P.mode, n: P.takes.length };
}
async function loadShot(data) {
  clearShot();
  P.mode = data.mode; P.W = data.W; P.H = data.H; P.mirror = !!data.mirror; P.matchLight = data.matchLight !== false;
  setGrid(P.W, P.H); sizeCanvas();
  const mk = async r => {
    let L;
    if (r.kind === 'image') {
      const img = await blobToCanvas(r.blob); L = imageLayerFromCanvas(img); L.blob = r.blob;
    } else L = await videoLayerFromBlob(r.blob, r.dur);
    Object.assign(L, { shift: r.shift, gain: r.gain, auto: r.auto, thr: r.thr, grow: r.grow, soft: r.soft, delay: r.delay || 0, sound: r.sound !== false });
    const pa = new Float32Array(r.paint); if (pa.length === S.mw * S.mh) L.paint = pa;
    return L;
  };
  if (data.plate) P.plate = await mk(data.plate);
  refreshPlate();
  for (const r of data.takes) P.takes.push(await mk(r));
  for (const L of P.takes) if (L.ready) { const px = (P.plate && L.auto) ? readSmall(L.src, L.shift) : null; buildMask(L, px); }
}
async function blobToCanvas(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image(); img.src = url; await img.decode().catch(() => waitFor(img, 'load', 8000));
  const c = document.createElement('canvas'); c.width = P.W; c.height = P.H; c.getContext('2d').drawImage(img, 0, 0, P.W, P.H);
  URL.revokeObjectURL(url); return c;
}
function clearShot() {
  for (const L of [P.plate, ...P.takes]) if (L) { if (L.url) URL.revokeObjectURL(L.url); if (L.kind === 'video') { L.src.pause(); L.src.removeAttribute('src'); L.src.load(); L.src.remove(); } }
  P.plate = null; P.takes = []; P.W = 0; P.H = 0; P.mirror = false; S.sel = -1; S.plateSmall = null; S.T = 0; S.playing = false;
}

// ---------- camera ----------
async function startCamera() {
  stopCamera();
  const vid = P.mode === 'photo' ? { width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  const c = { video: Object.assign({ facingMode: { ideal: S.facing } }, vid), audio: P.mode === 'video' };
  try { S.stream = await navigator.mediaDevices.getUserMedia(c); }
  catch (e) {
    if (c.audio) { try { c.audio = false; S.stream = await navigator.mediaDevices.getUserMedia(c); toast('No microphone, so takes will be silent.'); } catch (e2) { S.stream = null; } }
  }
  if (!S.stream) { toast('No camera access. Allow the camera for this site in Settings, then try again.', 4000); return false; }
  S.hasAudio = S.stream.getAudioTracks().length > 0;
  const tr = S.stream.getVideoTracks()[0];
  // lock exposure and focus where the browser allows it (Android Chrome), so takes match
  try { const caps = tr.getCapabilities ? tr.getCapabilities() : {}; S.caps = caps; } catch (e) { S.caps = {}; }
  video.srcObject = S.stream; video.muted = true;
  await video.play().catch(() => {});
  await waitFor(video, 'loadeddata', 8000).catch(() => {});
  for (let i = 0; i < 20 && !video.videoWidth; i++) await sleep(50);
  if (!P.W) { P.W = video.videoWidth || 1280; P.H = video.videoHeight || 720; setGrid(P.W, P.H); sizeCanvas(); }
  wake(true);
  return true;
}
function stopCamera() {
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; }
  video.pause(); video.srcObject = null; wake(false);
}
async function lockCamera() {
  const tr = S.stream && S.stream.getVideoTracks()[0]; if (!tr || !tr.applyConstraints) return;
  const caps = S.caps || {}, adv = {};
  if (caps.exposureMode && caps.exposureMode.includes('manual')) adv.exposureMode = 'manual';
  if (caps.whiteBalanceMode && caps.whiteBalanceMode.includes('manual')) adv.whiteBalanceMode = 'manual';
  if (caps.focusMode && caps.focusMode.includes('manual')) adv.focusMode = 'manual';
  if (Object.keys(adv).length) { try { await tr.applyConstraints({ advanced: [adv] }); } catch (e) { /* not allowed here */ } }
}
let wakeLock = null;
async function wake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* not available */ }
}
const camLandscape = () => video.videoWidth > video.videoHeight;
const shotLandscape = () => P.W > P.H;
const orientationOK = () => !video.videoWidth || camLandscape() === shotLandscape();
const flipNow = () => S.view === 'shoot' ? (S.facing === 'user') : P.mirror;

// ---------- audio ----------
function ensureAudio() {
  if (!S.audio) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    const ctx = new AC(); const speakers = ctx.createGain(); speakers.connect(ctx.destination);
    S.audio = { ctx, speakers, mix: ctx.createMediaStreamDestination ? ctx.createMediaStreamDestination() : null };
  }
  if (S.audio.ctx.state === 'suspended') S.audio.ctx.resume().catch(() => {});
  for (const L of P.takes) routeAudio(L);
  return S.audio;
}
function routeAudio(L) {
  if (L.kind !== 'video' || L.node || !S.audio) return;
  try {
    const a = S.audio; L.node = a.ctx.createMediaElementSource(L.src); L.gainNode = a.ctx.createGain();
    L.node.connect(L.gainNode); L.gainNode.connect(a.speakers); if (a.mix) L.gainNode.connect(a.mix);
    L.src.muted = false; L.src.volume = 1;
  } catch (e) { console.warn('audio route', e); }
}
function setGains() {
  for (const L of P.takes) if (L.gainNode) L.gainNode.gain.value = L.sound ? 1 : 0;
  if (S.audio) S.audio.speakers.gain.value = (S.view === 'shoot' && !S.hear) ? 0 : 1;
}
function beep(hi) {
  const a = ensureAudio(); if (!a) return;
  const o = a.ctx.createOscillator(), g = a.ctx.createGain(), t = a.ctx.currentTime;
  o.frequency.value = hi ? 1320 : 880; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + (hi ? 0.35 : 0.12));
  o.connect(g); g.connect(a.ctx.destination); o.start(t); o.stop(t + 0.4);
}

// ---------- video clock ----------
const totalDur = () => Math.max(0.1, ...P.takes.filter(L => L.kind === 'video').map(L => L.delay + L.dur));
function syncVideos(T, playing, list) {
  for (const L of list || P.takes) {
    if (L.kind !== 'video' || !L.ready) continue;
    const v = L.src, lt = T - L.delay, end = Math.max(0, L.dur - 0.05), target = clamp(lt, 0, end);
    const inside = playing && lt >= 0 && lt < end;
    if (!inside) { if (!v.paused) v.pause(); if (Math.abs(v.currentTime - target) > 0.06 && !v.seeking) v.currentTime = target; continue; }
    if (v.paused) { if (Math.abs(v.currentTime - target) > 0.1) v.currentTime = target; v.play().catch(() => {}); }
    else if (Math.abs(v.currentTime - target) > 0.2 && !v.seeking) v.currentTime = target;
  }
}

// ---------- render loop ----------
function render() {
  if (!P.W) return;
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.95, 0.93, 0.88, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  const flip = flipNow();
  if (S.view === 'shoot') {
    if (S.stream && video.readyState >= 2 && orientationOK()) {
      if (!S.camTex) S.camTex = newTex();
      uploadSource(S.camTex, video);
      drawQuad(S.camTex, null, { flip });
    }
    const ga = S.ghost / 100;
    if (!P.plate && P.takes[0] && S.replace !== 0) drawQuad(P.takes[0].tex, null, { flip, alpha: ga * 0.45 });
    if (S.moved && P.plate) drawQuad(P.plate.tex, null, { flip, alpha: 0.45 });
    for (const L of overlays()) {
      if (P.takes.indexOf(L) === S.replace) continue;
      if (!L.ready || !L.maskTex) continue;
      drawQuad(L.tex, L.maskTex, { flip, alpha: ga, sh: shUV(L), gain: gainOf(L) });
    }
  } else {
    const B = baseLayer(); if (!B) return;
    drawQuad(B.tex, null, { flip, sh: B === P.plate ? null : shUV(B), gain: B === P.plate ? ONE : gainOf(B) });
    for (const L of overlays()) {
      if (!L.ready || !L.maskTex) continue;
      drawQuad(L.tex, L.maskTex, { flip, sh: shUV(L), gain: gainOf(L) });
    }
    const L = P.takes[S.sel];
    if (S.showCut && !S.exporting && L && L !== B && L.maskTex && S.sel >= 0) drawQuad(L.tex, L.maskTex, { flip, tint: [1, 0.28, 0.69, 0.42] });
  }
}
function tick() {
  S.loop = requestAnimationFrame(tick);
  if (S.screen !== 'studio') return;
  S.frames++;
  const vids = P.takes.filter(L => L.kind === 'video' && L.ready);
  if (vids.length) {
    if (S.playing) {
      S.T = (performance.now() - S.t0) / 1000;
      const D = totalDur();
      if (S.view === 'edit' && S.T >= D) {
        if (S.exporting) S.T = D; else { S.t0 = performance.now(); S.T = 0; }
      }
      if (S.view === 'shoot' && !S.recording && S.T >= D + 0.6) { S.t0 = performance.now(); S.T = 0; }
    }
    syncVideos(S.T, S.playing);
    for (const L of vids) {
      if (L.src.readyState < 2) continue;
      uploadSource(L.tex, L.src);
      if (L !== baseLayer() || P.plate) {
        const px = (P.plate && L.auto) ? readSmall(L.src, L.shift) : null;
        buildMask(L, px);
      }
    }
    if (S.view === 'edit') updateTime();
  }
  if (S.view === 'shoot') {
    if (S.frames % 10 === 0) checkMoved();
    updateShootUI();
    if (S.recording) {
      const t = (performance.now() - S.recStart) / 1000;
      $('recTime').textContent = fmt(t) + ' / ' + fmt(VIDEO_MAX);
      if (t >= VIDEO_MAX) stopTake();
    }
  }
  render();
  if (S.recCtx) S.recCtx.drawImage(canvas, 0, 0, S.recCanvas.width, S.recCanvas.height);
}
const fmt = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');

// did the phone move since the empty room was grabbed?
function checkMoved() {
  if (!P.plate || !S.stream || video.readyState < 2 || !orientationOK()) { setMoved(false); return; }
  const est = estimateShift(S.plateGray, grayOf(readSmall(video, null)));
  const m = Math.hypot(est.shift[0], est.shift[1]);
  setMoved(S.moved ? m > 1.0 : m > 1.6);
}
function setMoved(m) {
  if (m === S.moved) return; S.moved = m;
  const w = $('warn');
  if (m) { w.textContent = 'The phone moved. Line the faint room up with the live view, or grab the empty room again.'; w.hidden = false; }
  else if (!w.dataset.kind) w.hidden = true;
}

// ---------- sizing ----------
function sizeCanvas() {
  if (!P.W) return;
  const cap = P.mode === 'photo' ? 1920 : 1280, k = Math.min(1, cap / Math.max(P.W, P.H));
  canvas.width = Math.round(P.W * k); canvas.height = Math.round(P.H * k);
  document.documentElement.style.setProperty('--ar', (P.H / P.W).toFixed(4));
  fitCanvas();
}
function fitCanvas() {
  const st = $('stage').getBoundingClientRect(); if (!st.width || !P.W) return;
  const a = P.W / P.H; let w = st.width, h = w / a;
  if (h > st.height) { h = st.height; w = h * a; }
  canvas.style.width = Math.round(w) + 'px'; canvas.style.height = Math.round(h) + 'px';
}
window.addEventListener('resize', () => setTimeout(fitCanvas, 60));
window.addEventListener('orientationchange', () => setTimeout(fitCanvas, 300));

// ---------- screens ----------
function show(id) {
  S.screen = id;
  $('home').hidden = id !== 'home'; $('studio').hidden = id !== 'studio';
  if (id === 'home') { stopCamera(); pauseAll(); refreshHome(); }
}
function pauseAll() { S.playing = false; for (const L of P.takes) if (L.kind === 'video') L.src.pause(); }
async function refreshHome() {
  const d = await dbGet('current');
  const b = $('continueBtn');
  if (d && (d.plate || d.takes.length)) { b.hidden = false; b.textContent = `Continue your ${d.mode} (${d.takes.length} take${d.takes.length === 1 ? '' : 's'})`; S.savedData = d; }
  else { b.hidden = true; S.savedData = null; }
}
async function newShot(mode) {
  clearShot(); await dbDel('current');
  P.mode = mode; S.facing = 'environment'; S.noPlate = false; S.replace = -1;
  show('studio'); setView('shoot');
  if (!(await startCamera())) return;
}
async function continueShot() {
  const d = S.savedData || await dbGet('current'); if (!d) return;
  show('studio'); $('hint').textContent = 'Opening your shot…';
  await loadShot(d);
  S.sel = P.takes.length - 1;
  setView(P.takes.length ? 'edit' : 'shoot');
  if (S.view === 'shoot') await startCamera();
}

function setView(v) {
  S.view = v; S.brush = 'off';
  $('shootPanel').hidden = v !== 'shoot'; $('editPanel').hidden = v !== 'edit';
  $('modeLabel').textContent = P.mode.toUpperCase();
  document.body.classList.toggle('editing', v === 'edit');
  $('flipBtn').hidden = v === 'edit';
  if (v === 'edit') {
    $('stepLabel').textContent = 'FINE-TUNE';
    stopCamera(); setMoved(false); $('warn').hidden = true; delete $('warn').dataset.kind;
    if (S.sel < 0 || S.sel >= P.takes.length) S.sel = P.takes.length - 1;
    S.T = 0; S.playing = false; syncVideos(0, false);
  } else {
    S.T = 0; S.t0 = performance.now(); S.playing = P.takes.some(L => L.kind === 'video');
  }
  setGains();
  syncControls(); renderStrip(); setTimeout(fitCanvas, 30);
}

// ---------- shoot ----------
function updateShootUI() {
  const n = P.takes.length, full = n >= MAX_TAKES && S.replace < 0;
  let hint, step;
  if (S.replace >= 0) { step = 'RESHOOT ' + (S.replace + 1); hint = P.mode === 'video' ? `Record take ${S.replace + 1} again. The other takes play along.` : `Take shot ${S.replace + 1} again.`; }
  else if (plateStep()) { step = 'EMPTY ROOM'; hint = 'Prop the phone so it can\u2019t move, step out of the shot, and grab the empty room.'; }
  else if (full) { step = 'FULL'; hint = 'That\u2019s six. Tap Done to fine-tune and save.'; }
  else if (!n) { step = 'TAKE 1'; hint = P.mode === 'video' ? 'Step into the shot and record take 1. The timer gives you time to get there.' : 'Step into the shot and take shot 1. The timer gives you time to get there.'; }
  else { step = 'TAKE ' + (n + 1); hint = 'Move somewhere new for take ' + (n + 1) + '. The see-through copies show where you already are.'; }
  if (S.lastHint !== hint) { $('hint').textContent = hint; S.lastHint = hint; }
  $('stepLabel').textContent = S.recording ? 'RECORDING' : step;
  const w = $('warn');
  if (!orientationOK() && P.W) { w.dataset.kind = 'rot'; w.textContent = `Turn the phone ${shotLandscape() ? 'sideways' : 'upright'} to match your first shot.`; w.hidden = false; }
  else if (w.dataset.kind === 'rot') { delete w.dataset.kind; w.hidden = !S.moved; if (S.moved) w.textContent = 'The phone moved. Line the faint room up with the live view, or grab the empty room again.'; }
  const ps = plateStep();
  const sh = $('shutter');
  sh.disabled = !S.stream || !orientationOK() || full;
  sh.classList.toggle('plate', ps); sh.classList.toggle('video', P.mode === 'video' && !ps);
  sh.classList.toggle('stop', S.recording); sh.classList.toggle('counting', S.counting);
  $('skipPlateBtn').hidden = !ps;
  $('regrabBtn').hidden = ps || !P.plate || S.recording;
  $('doneBtn').disabled = !n || S.recording || S.counting;
  $('flipBtn').disabled = !!(P.plate || n);
}
function shutterPress() {
  if (S.view !== 'shoot') return;
  if (S.recording) { stopTake(); return; }
  if (S.counting) { cancelCount(); return; }
  if ($('shutter').disabled) return;
  ensureAudio();
  const ps = plateStep();
  const secs = ps ? Math.min(S.timer, 3) : S.timer;
  countdown(secs, () => ps ? grabPlate() : (P.mode === 'video' ? startTake() : takePhoto()));
}
function countdown(secs, then) {
  if (!secs) { then(); return; }
  S.counting = true; let left = secs; const c = $('count');
  const step = () => {
    if (!S.counting) return;
    if (left <= 0) { c.hidden = true; S.counting = false; then(); return; }
    c.textContent = left; c.hidden = false; c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop');
    beep(false); left--; S.countTimer = setTimeout(step, 1000);
  };
  step();
}
function cancelCount() { S.counting = false; clearTimeout(S.countTimer); $('count').hidden = true; }
function flash() { const f = $('flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
function grabPlate() {
  if (!orientationOK()) return;
  beep(true); flash();
  P.mirror = S.facing === 'user';
  const L = imageLayerFromCanvas(grabCanvas()); L.paint = new Float32Array(S.mw * S.mh);
  P.plate = L; refreshPlate(); lockCamera();
  for (const T of P.takes) { if (T.kind === 'image') analyse(T, T.src); else if (T.ready) firstFrameAnalyse(T); }
  setMoved(false); renderStrip(); save();
  toast('Empty room saved. Now step in.');
}
function placeTake(L) {
  if (S.replace >= 0 && S.replace < P.takes.length) {
    const old = P.takes[S.replace]; L.auto = old.auto; L.thr = old.thr; L.grow = old.grow; L.soft = old.soft; L.sound = old.sound;
    if (old.url) URL.revokeObjectURL(old.url);
    if (old.kind === 'video') { old.src.pause(); old.src.remove(); }
    P.takes[S.replace] = L; S.sel = S.replace; S.replace = -1;
  } else { P.takes.push(L); S.sel = P.takes.length - 1; }
  if (!P.plate && P.takes.length === 1) P.mirror = S.facing === 'user';
  if (!P.plate && L !== P.takes[0]) L.auto = false;
}
function takePhoto() {
  if (!orientationOK()) return;
  beep(true); flash();
  const L = imageLayerFromCanvas(grabCanvas());
  placeTake(L); analyse(L, L.src);
  renderStrip(); save();
  if (S.replace < 0 && P.takes.length >= MAX_TAKES) toast('Six takes. Tap Done to fine-tune.');
}
function pickRecMime() {
  if (!window.MediaRecorder) return null;
  return ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
}
function startTake() {
  if (!orientationOK()) return;
  const mime = pickRecMime(); if (mime === null) { toast('This browser cannot record video.'); return; }
  try { S.recorder = new MediaRecorder(S.stream, mime ? { mimeType: mime, videoBitsPerSecond: 6e6 } : {}); }
  catch (e) { try { S.recorder = new MediaRecorder(S.stream); } catch (e2) { toast('Recording failed to start.'); return; } }
  S.chunks = []; S.recorder.ondataavailable = e => { if (e.data && e.data.size) S.chunks.push(e.data); };
  beep(true);
  S.recorder.start(250); S.recording = true; S.recStart = performance.now(); document.body.classList.add('recording');
  $('rec').hidden = false;
  // earlier takes play from their start, in step with this one
  setGains(); S.t0 = S.recStart; S.T = 0; S.playing = true;
}
function stopTake() {
  if (!S.recording) return;
  const r = S.recorder, dur = (performance.now() - S.recStart) / 1000;
  S.recording = false; $('rec').hidden = true; document.body.classList.remove('recording'); S.playing = true; S.t0 = performance.now(); S.T = 0;
  S.busy = true;
  r.onstop = async () => {
    const type = (r.mimeType || 'video/webm').split(';')[0];
    const blob = new Blob(S.chunks, { type }); S.recorder = null;
    if (dur < 0.4 || !blob.size) { S.busy = false; toast('That take was too short.'); return; }
    $('hint').textContent = 'Saving the take…';
    const L = await videoLayerFromBlob(blob, dur);
    placeTake(L);
    if (!L.ready) toast('That take would not play back here. Try again.');
    if (S.audio) routeAudio(L);
    setGains(); renderStrip(); save(); S.busy = false; S.lastHint = '';
  };
  r.stop();
}

// ---------- edit ----------
function selLayer() { return P.takes[S.sel] || null; }
function syncControls() {
  $('ghost').value = S.ghost; $('ghostVal').textContent = S.ghost + '%';
  $('timerBtn').textContent = S.timer ? 'Timer ' + S.timer + 's' : 'Timer off';
  $('hearRow').hidden = P.mode !== 'video';
  $('hear').checked = S.hear;
  $('lightBtn').setAttribute('aria-pressed', P.matchLight);
  $('transport').hidden = P.mode !== 'video';
  $('exportBtn').textContent = P.mode === 'video' ? 'Save video' : 'Save photo';
  $('addBtn').disabled = P.takes.length >= MAX_TAKES;
  const L = selLayer(), isBase = L && !P.plate && S.sel === 0;
  $('takeTools').hidden = !L || isBase;
  $('reshootBtn').hidden = !L && !P.plate; $('deleteBtn').hidden = !L;
  if (!L) {
    $('layerTitle').textContent = 'Empty room';
    $('layerNote').textContent = 'Every take sits on this. If the light changed, grab it again.';
    return;
  }
  $('layerTitle').textContent = 'Take ' + (S.sel + 1);
  if (isBase) { $('layerNote').textContent = 'No empty room, so this take is the background. Paint the others in with Keep.'; return; }
  $('layerNote').textContent = !P.plate ? 'Paint where this take should show with Keep.' : (L.auto ? 'Pink shows what is cut from this take. Fix spots with the brush.' : 'Auto cut is off. Only what you paint with Keep shows.');
  $('autoBtn').setAttribute('aria-pressed', !!(L.auto && P.plate)); $('autoBtn').disabled = !P.plate;
  $('cutBtn').setAttribute('aria-pressed', S.showCut);
  $('autoSliders').hidden = !(L.auto && P.plate);
  $('thr').value = L.thr; $('thrVal').textContent = L.thr;
  $('grow').value = L.grow; $('growVal').textContent = L.grow;
  $('soft').value = L.soft; $('softVal').textContent = L.soft;
  $('size').value = S.size; $('sizeVal').textContent = S.size;
  document.querySelectorAll('#brushSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === S.brush));
  $('undoBtn').disabled = !L.undo.length;
  $('videoTools').hidden = L.kind !== 'video';
  $('delay').value = Math.round(L.delay * 10); $('delayVal').textContent = L.delay.toFixed(1) + 's';
  $('soundBtn').setAttribute('aria-pressed', L.sound);
  $('stage').classList.toggle('painting', S.view === 'edit' && S.brush !== 'off');
}
function renderStrip() {
  const st = $('strip'); st.innerHTML = '';
  const mk = (label, thumb, idx, cls) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'thumb ' + (cls || '');
    if (S.view === 'edit' && idx === S.sel) b.classList.add('on');
    if (thumb) b.style.backgroundImage = `url(${thumb})`;
    b.innerHTML = `<span>${label}</span>`;
    b.onclick = () => { if (S.recording || S.counting) return; S.sel = idx; if (S.view !== 'edit') setView('edit'); else { syncControls(); renderStrip(); } };
    st.appendChild(b);
  };
  if (P.plate) mk('ROOM', P.plate.thumb, -1, 'room');
  P.takes.forEach((L, i) => mk(String(i + 1), L.thumb, i, L.kind === 'video' ? 'vid' : ''));
  if (!P.plate && !P.takes.length) { const e = document.createElement('div'); e.className = 'strip-empty'; e.textContent = 'Your takes land here'; st.appendChild(e); }
}
function remask(L) {
  if (!L || !L.ready) return;
  if (L.kind === 'video' && S.view === 'edit' && !S.playing) { /* next tick rebuilds from the current frame */ }
  const px = (P.plate && L.auto) ? readSmall(L.src, L.shift) : null;
  buildMask(L, px);
}

// brush
let painting = null;
function stageToGrid(e) {
  const r = canvas.getBoundingClientRect();
  let x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (flipNow()) x = 1 - x;
  return [x * S.mw, y * S.mh, r];
}
function dab(L, gx, gy) {
  const R = S.size * 0.5 + 0.5, target = S.brush === 'keep' ? 1 : S.brush === 'remove' ? -1 : 0;
  const x0 = Math.max(0, Math.floor(gx - R)), x1 = Math.min(S.mw - 1, Math.ceil(gx + R));
  const y0 = Math.max(0, Math.floor(gy - R)), y1 = Math.min(S.mh - 1, Math.ceil(gy + R));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const d = Math.hypot(x + 0.5 - gx, y + 0.5 - gy) / R; if (d >= 1) continue;
    const w = d < 0.6 ? 1 : 1 - (d - 0.6) / 0.4;
    const i = y * S.mw + x; L.paint[i] += (target - L.paint[i]) * w;
  }
}
function showRing(e) {
  const ring = $('brushRing'), r = canvas.getBoundingClientRect(), st = $('stage').getBoundingClientRect();
  const px = S.size / S.mw * r.width;
  ring.style.width = ring.style.height = px + 'px';
  ring.style.left = (e.clientX - st.left - px / 2) + 'px'; ring.style.top = (e.clientY - st.top - px / 2) + 'px';
  ring.className = 'brush-ring ' + S.brush; ring.hidden = false;
}
$('stage').addEventListener('pointerdown', e => {
  if (S.view !== 'edit' || S.brush === 'off') return;
  const L = selLayer(); if (!L || (!P.plate && S.sel === 0)) return;
  e.preventDefault(); $('stage').setPointerCapture(e.pointerId);
  L.undo.push(L.paint.slice()); if (L.undo.length > 20) L.undo.shift();
  const [gx, gy] = stageToGrid(e); painting = { L, last: [gx, gy] };
  dab(L, gx, gy); remask(L); showRing(e);
});
$('stage').addEventListener('pointermove', e => {
  if (!painting) return;
  const [gx, gy] = stageToGrid(e), [lx, ly] = painting.last;
  const dist = Math.hypot(gx - lx, gy - ly), step = Math.max(0.7, S.size * 0.15);
  for (let s = step; s <= dist; s += step) dab(painting.L, lx + (gx - lx) * s / dist, ly + (gy - ly) * s / dist);
  if (dist >= step) painting.last = [gx, gy];
  remask(painting.L); showRing(e);
});
const endPaint = () => { if (!painting) return; painting = null; $('brushRing').hidden = true; syncControls(); save(); };
$('stage').addEventListener('pointerup', endPaint); $('stage').addEventListener('pointercancel', endPaint);

// video transport
function updateTime() {
  const D = totalDur();
  $('timeLab').textContent = S.T.toFixed(1) + 's';
  if (!S.scrubbing) $('scrub').value = Math.round(1000 * clamp(S.T / D, 0, 1));
  $('playBtn').innerHTML = S.playing ? '&#10073;&#10073;' : '&#9654;';
}
function togglePlay() {
  if (S.playing) { S.playing = false; syncVideos(S.T, false); }
  else { ensureAudio(); setGains(); if (S.T >= totalDur() - 0.05) S.T = 0; S.t0 = performance.now() - S.T * 1000; S.playing = true; }
  updateTime();
}

// ---------- export ----------
function stamp(ext) { const d = new Date(), p = n => String(n).padStart(2, '0'); return `doppel-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`; }
function openSheet(which) { $('exportSheet').hidden = false; $('expWorking').hidden = which !== 'working'; $('expDone').hidden = which !== 'done'; }
async function exportPhoto() {
  S.exporting = true; render();
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.94));
  S.exporting = false; render();
  showResult(blob, 'image');
}
async function exportVideo() {
  if (S.exporting) return;
  const mime = pickRecMime(); if (mime === null) { toast('This browser cannot record video.'); return; }
  ensureAudio(); setGains();
  S.exporting = true; S.exportCancel = false; openSheet('working'); $('expBar').style.width = '0%';
  S.playing = false; S.T = 0; syncVideos(0, false); await sleep(350);
  const rc = document.createElement('canvas'); rc.width = canvas.width; rc.height = canvas.height;
  S.recCanvas = rc; S.recCtx = rc.getContext('2d'); render(); S.recCtx.drawImage(canvas, 0, 0);
  const stream = rc.captureStream(30);
  const anySound = P.takes.some(L => L.kind === 'video' && L.sound && L.node);
  if (anySound && S.audio && S.audio.mix) S.audio.mix.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  let rec;
  const bits = Math.round(rc.width * rc.height * 30 * 0.14);
  try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bits } : { videoBitsPerSecond: bits }); }
  catch (e) { rec = new MediaRecorder(stream); }
  const chunks = []; rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.start(250);
  const D = totalDur();
  S.t0 = performance.now(); S.T = 0; S.playing = true;
  await new Promise(res => {
    const chk = setInterval(() => {
      $('expBar').style.width = Math.min(100, 100 * S.T / D).toFixed(1) + '%';
      if (S.exportCancel || S.T >= D) { clearInterval(chk); res(); }
    }, 100);
  });
  await sleep(150);
  S.playing = false; syncVideos(S.T, false);
  const blob = await new Promise(res => { rec.onstop = () => res(new Blob(chunks, { type: (rec.mimeType || 'video/webm').split(';')[0] })); rec.stop(); });
  S.recCtx = null; S.recCanvas = null; S.exporting = false;
  if (S.exportCancel) { $('exportSheet').hidden = true; return; }
  showResult(blob, 'video');
}
function showResult(blob, kind) {
  openSheet('done');
  const ext = kind === 'image' ? 'jpg' : (blob.type.includes('mp4') ? 'mp4' : 'webm');
  const name = stamp(ext);
  S.result = new File([blob], name, { type: blob.type || (kind === 'image' ? 'image/jpeg' : 'video/webm') });
  if (S.resultUrl) URL.revokeObjectURL(S.resultUrl);
  S.resultUrl = URL.createObjectURL(blob);
  $('expTag').textContent = kind === 'image' ? 'PHOTO' : 'VIDEO';
  const img = $('expImg'), v = $('expVideo');
  img.hidden = kind !== 'image'; v.hidden = kind === 'image';
  if (kind === 'image') img.src = S.resultUrl; else { v.src = S.resultUrl; v.muted = true; v.play().catch(() => {}); }
  $('expInfo').textContent = `${name} \u00b7 ${(blob.size / 1048576).toFixed(1)} MB`;
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [S.result] }));
  $('expSave').hidden = !canShare;
  const a = $('expLink'); a.href = S.resultUrl; a.download = name; a.hidden = canShare;
}
function closeResult() {
  $('exportSheet').hidden = true; const v = $('expVideo'); v.pause(); v.removeAttribute('src'); v.load(); $('expImg').removeAttribute('src');
  if (S.resultUrl) { URL.revokeObjectURL(S.resultUrl); S.resultUrl = null; }
}

// ---------- wiring ----------
$('newPhotoBtn').onclick = () => askNew('photo');
$('newVideoBtn').onclick = () => askNew('video');
function askNew(mode) {
  S.pendingMode = mode;
  if (S.savedData) $('newSheet').hidden = false; else newShot(mode);
}
$('newYes').onclick = () => { $('newSheet').hidden = true; newShot(S.pendingMode); };
$('newNo').onclick = () => { $('newSheet').hidden = true; };
$('continueBtn').onclick = continueShot;
$('backBtn').onclick = () => { if (S.recording) stopTake(); cancelCount(); saveNow(); show('home'); };
$('flipBtn').onclick = async () => { if (P.plate || P.takes.length) return; S.facing = S.facing === 'user' ? 'environment' : 'user'; P.W = 0; await startCamera(); };
$('shutter').onclick = shutterPress;
$('timerBtn').onclick = () => { const o = [0, 3, 5, 10]; S.timer = o[(o.indexOf(S.timer) + 1) % o.length]; localStorage.setItem('doppel.timer', S.timer); syncControls(); };
$('ghost').oninput = e => { S.ghost = +e.target.value; localStorage.setItem('doppel.ghost', S.ghost); $('ghostVal').textContent = S.ghost + '%'; };
$('hear').onchange = e => { S.hear = e.target.checked; if (S.hear) ensureAudio(); setGains(); };
$('doneBtn').onclick = () => { if (!P.takes.length) return; S.replace = -1; setView('edit'); };
$('skipPlateBtn').onclick = () => { S.noPlate = true; S.lastHint = ''; toast('Fine. Take 1 becomes the background, and you paint the other takes in with the brush.', 4500); };
$('regrabBtn').onclick = () => { cancelCount(); countdown(Math.min(S.timer, 3), grabPlate); };
$('addBtn').onclick = async () => { if (P.takes.length >= MAX_TAKES) return; S.replace = -1; setView('shoot'); await startCamera(); };
$('reshootBtn').onclick = async () => { const L = selLayer(); S.replace = L ? S.sel : -1; setView('shoot'); await startCamera(); if (!L) toast('Step out of the shot, then tap Grab the empty room again.', 4000); };
$('deleteBtn').onclick = () => {
  const L = selLayer(); if (!L) return;
  if (L.url) URL.revokeObjectURL(L.url); if (L.kind === 'video') { L.src.pause(); L.src.remove(); }
  P.takes.splice(S.sel, 1); S.sel = Math.min(S.sel, P.takes.length - 1);
  if (!P.plate && P.takes[0]) P.takes[0].auto = false;
  save(); if (!P.takes.length) { setView('shoot'); startCamera(); return; }
  syncControls(); renderStrip();
};
$('autoBtn').onclick = () => { const L = selLayer(); if (!L || !P.plate) return; L.auto = !L.auto; remask(L); syncControls(); save(); };
$('cutBtn').onclick = () => { S.showCut = !S.showCut; syncControls(); };
$('lightBtn').onclick = () => { P.matchLight = !P.matchLight; for (const L of P.takes) remask(L); syncControls(); save(); };
for (const k of ['thr', 'grow', 'soft']) $(k).oninput = e => { const L = selLayer(); if (!L) return; L[k] = +e.target.value; $(k + 'Val').textContent = L[k]; remask(L); save(); };
$('size').oninput = e => { S.size = +e.target.value; $('sizeVal').textContent = S.size; };
$('delay').oninput = e => { const L = selLayer(); if (!L) return; L.delay = +e.target.value / 10; $('delayVal').textContent = L.delay.toFixed(1) + 's'; syncVideos(S.T, S.playing); save(); };
$('soundBtn').onclick = () => { const L = selLayer(); if (!L) return; L.sound = !L.sound; ensureAudio(); setGains(); syncControls(); save(); };
document.querySelectorAll('#brushSeg button').forEach(b => b.onclick = () => { S.brush = b.dataset.v; if (S.brush !== 'off') S.showCut = true; syncControls(); });
$('undoBtn').onclick = () => { const L = selLayer(); if (!L || !L.undo.length) return; L.paint = L.undo.pop(); remask(L); syncControls(); save(); };
$('playBtn').onclick = togglePlay;
$('scrub').addEventListener('pointerdown', () => { S.scrubbing = true; });
$('scrub').addEventListener('input', e => { S.playing = false; S.T = +e.target.value / 1000 * totalDur(); S.t0 = performance.now() - S.T * 1000; syncVideos(S.T, false); updateTime(); });
$('scrub').addEventListener('change', () => { S.scrubbing = false; });
$('exportBtn').onclick = () => { if (P.mode === 'video') exportVideo(); else exportPhoto(); };
$('expCancel').onclick = () => { S.exportCancel = true; };
$('expClose').onclick = closeResult;
$('expSave').onclick = async () => {
  try { await navigator.share({ files: [S.result], title: 'Doppel' }); }
  catch (e) { if (e && e.name !== 'AbortError') { $('expLink').hidden = false; toast('Sharing failed. Use Download file.'); } }
};
// Bluetooth remotes and keyboards
document.addEventListener('keydown', e => {
  if (S.screen !== 'studio' || e.target.tagName === 'INPUT') return;
  if (S.view === 'shoot' && ['Enter', ' ', 'PageDown', 'ArrowRight', 'AudioVolumeUp'].includes(e.key)) { e.preventDefault(); shutterPress(); }
  else if (S.view === 'edit' && P.mode === 'video' && e.key === ' ') { e.preventDefault(); togglePlay(); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (S.recording) stopTake(); cancelCount(); saveNow(); }
  else if (S.screen === 'studio' && S.view === 'shoot' && !S.stream) startCamera();
});
// no pinch zoom on iOS either
document.addEventListener('gesturestart', e => e.preventDefault());

// ---------- start ----------
$('ver').textContent = VERSION;
try { initGL(); } catch (e) { toast('This phone could not start the graphics this app needs.'); console.error(e); }
openDB().then(refreshHome);
tick();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// test hook
window.Doppel = { S, P, version: VERSION, render, estimateShift, grayOf, readSmall, saveNow, dbGet, totalDur };
})();
