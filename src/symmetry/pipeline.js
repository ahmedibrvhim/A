/*
  Vision pipeline v2. 100% in the browser: the photo never leaves the device (only the model files are downloaded).

  1. decode + downscale the selfie
  2. FaceLandmarker pass 1 (478 pts + 4x4 column-major facial transformation matrix) -> roll from the MATRIX and roll from the EYE LINE
  3. dual roll cross-check: if they disagree by > 5° the pose is flagged unreliable and the photo is NOT rotated
  4. otherwise rotate by -roll with ONE affine transform (makeRotation): the same numbers draw the photo, map the landmarks and bring
     anything back to the original frame. FaceLandmarker pass 2 runs on the straightened photo (native coordinates) and the drift between
     "pass-1 landmarks mapped through the transform" and "pass-2 landmarks" is measured as a sync check.
  5. Face parsing (BiSeNet-ResNet18, CelebAMask-HQ, ONNX Runtime Web in a worker; see parsing/): 512 px face crop, mirrored pass averaged
       parse.raw / parse.labels   per-pixel anatomical part, untouched / with stray blobs removed (no hole filling, no smoothing)
       parse.conf / parse.probs   confidence of the winning part / all 19 class probabilities
       rawAutoMask, confidenceFilteredMask   face = union of the face parts (eyes, nose, lips ... are parts, not filled holes)
       validity                   0 where the winning probability is low: excluded from IoU
     If the parser cannot load, the previous ImageSegmenter (selfie_multiclass_256x256) is used as a fallback (no anatomical features).
  6. pose gate + full 3D un-rotation offsets (only when the matrix is a trustworthy rotation)

  @mediapipe/tasks-vision is loaded lazily (dynamic import). Nothing in the editor ever calls this file again: edits only recompute maths.
*/
import { faceProbability, featureOutlines, headOutline } from './headmask.js';
import { FACE_OVAL, FEATURES } from './features.js';
import { humanCheck } from './human.js';
import { loadParser } from './parsing/parser.js';
import { featureLoopsFrom, headOutlineFrom, runParsing, faceMaskFrom } from './parsing/run.js';
import {
  ANCHORS, PAIRS, cheekNoseRatio, eulerFromMatrix, makeRotation, poseFromAngles, rollCrossCheck, rollFromEyes, rotationFromMatrix, unrotate3D,
} from './math.js';

// Keep this version equal to the one pinned in package.json: the WASM runtime must match the JS bundle.
export const TASKS_VISION_VERSION = '1.4.0';
// Files are served from your own site (public/models, filled by scripts/fetch-models.mjs). If one is missing the public servers are used.
const CDN = {
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`,
  landmarker: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  segmenter: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
};
const LOCAL = {
  wasm: '/models/wasm',
  landmarker: '/models/face_landmarker.task',
  segmenter: '/models/selfie_multiclass_256x256.tflite',
};
export const WASM_URL = CDN.wasm;
export const FACE_LANDMARKER_URL = CDN.landmarker;
export const SEGMENTER_URL = CDN.segmenter;
// approximate decoded sizes in bytes: only used to turn "bytes received" into a percentage
const EXPECTED = { wasm: 10.5e6, landmarker: 3.8e6, parser: 26.3e6 };

export const CONFIG = {
  maxSide: 960,            // working resolution (longest side)
  fallbackFaceClass: 3,    // selfie_multiclass order: 0 background, 1 hair, 2 body-skin, 3 face-skin, 4 clothes, 5 others
  faceConfidence: 0.6,     // P(face-skin) needed to count as face
  uncertainLow: 0.2,       // below this it is confidently "not face"; between low and faceConfidence = uncertain
  rollTolerance: 5,        // degrees: matrix roll vs eye-line roll
  driftIds: [1, 33, 263, 61, 291, 152, 10],
};
const BG = '#0b0c0f';

export class SymmetryError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// ───────────────────────── models (created once, reused) ─────────────────────────
// Download progress is shared state so the page can show it even when loading started earlier (preload while the guide is read).
const dl = { phase: 'idle', loaded: { wasm: 0, landmarker: 0, parser: 0 }, fraction: 0 };   // phase: idle | download | init | ready
const listeners = new Set();
function emit() {
  const parts = Object.keys(EXPECTED);
  const dlFrac = parts.reduce((s, k) => s + Math.min(1, dl.loaded[k] / EXPECTED[k]) * EXPECTED[k], 0) / parts.reduce((s, k) => s + EXPECTED[k], 0);
  dl.fraction = dl.phase === 'ready' ? 1 : dl.phase === 'init' ? 0.9 : 0.9 * dlFrac;       // downloading = first 90%, compile + start = last 10%
  listeners.forEach((f) => { try { f({ phase: dl.phase, fraction: dl.fraction }); } catch (e) { /* ignore */ } });
}
// onChange({ phase, fraction 0..1 }) is called now and on every change. Returns an unsubscribe function.
export function subscribeModelProgress(onChange) {
  listeners.add(onChange); onChange({ phase: dl.phase, fraction: dl.fraction });
  return () => listeners.delete(onChange);
}

// Reads a file with a progress callback. Rejects if the server answered with the SPA fallback page (file missing) or an error.
async function fetchBytes(url, key, keep) {
  const res = await fetch(url);
  const type = res.headers.get('content-type') || '';
  if (!res.ok || /text\/html/i.test(type)) throw new Error('unavailable: ' + url);
  if (!res.body || !res.body.getReader) { const buf = new Uint8Array(await res.arrayBuffer()); dl.loaded[key] = EXPECTED[key]; emit(); return keep ? buf : null; }
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length; if (keep) chunks.push(value);
    dl.loaded[key] = got; emit();
  }
  dl.loaded[key] = Math.max(got, EXPECTED[key]); emit();
  if (!keep) return null;
  const out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
// same-origin copy first, public server second
async function fetchWithFallback(key, path, keep) {
  try { return { bytes: await fetchBytes(LOCAL[key] + path, key, keep), base: LOCAL[key] }; }
  catch (e) { dl.loaded[key] = 0; return { bytes: await fetchBytes(CDN[key] + path, key, keep), base: CDN[key] }; }
}

const PARSER_WAIT = 45000;
let modelsPromise = null;
export function loadModels() {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      dl.phase = 'download'; emit();
      // everything downloads at the same time: the landmarker (kept as bytes), the parser (in its worker) and the WASM runtime.
      // The scanner NEVER waits on the parser for more than PARSER_WAIT: if it is slower, this photo uses the basic segmenter
      // while the parser keeps loading in the background for the next one.
      const parserState = { ok: false };
      const parserReady = loadParser((got, total) => { dl.loaded.parser = (got / total) * EXPECTED.parser; emit(); })
        .then(() => { parserState.ok = true; dl.loaded.parser = EXPECTED.parser; emit(); })
        .catch((e) => { console.warn('[symmetry] face parsing unavailable, using the basic segmenter:', e && e.message); });
      const [{ FilesetResolver, FaceLandmarker, ImageSegmenter }, lmFile, wasmFile] = await Promise.all([
        import('@mediapipe/tasks-vision'),
        fetchWithFallback('landmarker', '', true),
        fetchWithFallback('wasm', '/vision_wasm_internal.wasm', false),
      ]);
      await Promise.race([parserReady, new Promise((r) => setTimeout(r, PARSER_WAIT))]);
      dl.phase = 'init'; emit();
      await new Promise((r) => setTimeout(r, 0));                 // let the page paint "starting" before the heavy compile blocks the thread
      const fileset = await FilesetResolver.forVisionTasks(wasmFile.base);
      const landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: lmFile.bytes, delegate: 'CPU' },
        runningMode: 'IMAGE', numFaces: 2, minFaceDetectionConfidence: 0.7, minFacePresenceConfidence: 0.7,
        outputFacialTransformationMatrixes: true, outputFaceBlendshapes: false,
      });
      // the old segmenter is only downloaded if the parser is not available
      let segmenterPromise = null;
      const loadSegmenter = () => {
        if (!segmenterPromise) {
          segmenterPromise = fetchWithFallback('segmenter', '', true)
            .then((f) => ImageSegmenter.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: f.bytes, delegate: 'CPU' }, runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: true }))
            .catch((e) => { segmenterPromise = null; throw e; });
        }
        return segmenterPromise;
      };
      dl.phase = 'ready'; emit();
      return { landmarker, parserState, loadSegmenter };
    })().catch((e) => { modelsPromise = null; dl.phase = 'idle'; dl.loaded = { wasm: 0, landmarker: 0, parser: 0 }; emit(); throw new SymmetryError('MODELS', e && e.message); });
  }
  return modelsPromise;
}

// ───────────────────────── image helpers ─────────────────────────
function decodeFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };      // browsers apply the EXIF orientation themselves
    img.onerror = () => { URL.revokeObjectURL(url); reject(new SymmetryError('IMAGE')); };
    img.src = url;
  });
}

function scaledCanvas(img) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new SymmetryError('IMAGE');
  const k = Math.min(1, CONFIG.maxSide / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = BG; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, scale: k };
}

// Draw `src` through the affine transform T (from makeRotation) onto its enlarged canvas: the SAME matrix that maps landmarks.
// The corners that the rotation uncovers are filled with the NEAREST edge pixel of the photo (border replication), not a flat colour,
// so no dark wedges appear around the straightened photo.
function applyTransform(src, T) {
  const c = document.createElement('canvas'); c.width = T.nw; c.height = T.nh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(...T.m); ctx.drawImage(src, 0, 0); ctx.setTransform(1, 0, 0, 1, 0, 0);
  try {
    const sw = src.width, sh = src.height;
    const sd = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
    const img = ctx.getImageData(0, 0, T.nw, T.nh), d = img.data;
    for (let y = 0; y < T.nh; y++) for (let x = 0; x < T.nw; x++) {
      const o = (y * T.nw + x) * 4;
      if (d[o + 3] >= 250) continue;                              // fully covered by the rotated photo
      const p = T.inv({ x: x + 0.5, y: y + 0.5 });
      const sx = Math.min(sw - 1, Math.max(0, Math.floor(p.x))), sy = Math.min(sh - 1, Math.max(0, Math.floor(p.y))), so = (sy * sw + sx) * 4;
      d[o] = sd[so]; d[o + 1] = sd[so + 1]; d[o + 2] = sd[so + 2]; d[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } catch (e) {
    ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = BG; ctx.fillRect(0, 0, T.nw, T.nh); ctx.globalCompositeOperation = 'source-over';
  }
  return c;
}

// normalized 2D mesh -> pixel units on all three axes (z shares x's scale). This pixel mesh is the ONE 3D point set used anywhere.
const toPx = (norm, W, H) => norm.map((p) => ({ x: p.x * W, y: p.y * H, z: (p.z || 0) * W }));

function detect(landmarker, canvas) {
  const res = landmarker.detect(canvas);
  if (!res.faceLandmarks || !res.faceLandmarks.length) return null;
  const mats = res.facialTransformationMatrixes || [];
  return { faces: res.faceLandmarks.length, lm: toPx(res.faceLandmarks[0], canvas.width, canvas.height), matrix: mats[0] ? Array.from(mats[0].data) : null };
}

// ───────────────────────── mask clean-up ─────────────────────────
// keep ONE connected blob (the one under the nose tip, else the biggest) and fill the holes inside it (eyes, nostrils, teeth ...)
function cleanMask(raw, W, H, seedX, seedY) {
  const N = W * H, label = new Int32Array(N), stack = new Int32Array(N);
  const sizes = [0];
  let n = 0;
  const flood = (start, id, src, want) => {
    let sp = 0, size = 0; stack[sp++] = start; label[start] = id;
    while (sp) {
      const p = stack[--sp]; size++;
      const x = p % W, y = (p / W) | 0;
      if (x > 0 && !label[p - 1] && src[p - 1] === want) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < W - 1 && !label[p + 1] && src[p + 1] === want) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && !label[p - W] && src[p - W] === want) { label[p - W] = id; stack[sp++] = p - W; }
      if (y < H - 1 && !label[p + W] && src[p + W] === want) { label[p + W] = id; stack[sp++] = p + W; }
    }
    return size;
  };
  for (let p = 0; p < N; p++) if (raw[p] && !label[p]) { n++; sizes[n] = flood(p, n, raw, 1); }
  if (!n) return new Uint8Array(N);
  const sx = Math.max(0, Math.min(W - 1, Math.round(seedX))), sy = Math.max(0, Math.min(H - 1, Math.round(seedY)));
  let keep = label[sy * W + sx];
  if (!keep) { let best = 0; for (let i = 1; i <= n; i++) if (sizes[i] > best) { best = sizes[i]; keep = i; } }
  const out = new Uint8Array(N);
  for (let p = 0; p < N; p++) out[p] = label[p] === keep ? 1 : 0;
  label.fill(0);
  let id = 0;
  const border = (p) => { const x = p % W, y = (p / W) | 0; return x === 0 || y === 0 || x === W - 1 || y === H - 1; };
  for (let p = 0; p < N; p++) if (!out[p] && !label[p] && border(p)) { id++; flood(p, id, out, 0); }
  for (let p = 0; p < N; p++) if (!out[p] && !label[p]) out[p] = 1;
  return out;
}

const resample = (src, mw, mh, W, H, Type) => {
  if (mw === W && mh === H) return src;
  const out = new Type(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = src[Math.min(mh - 1, ((y * mh) / H) | 0) * mw + Math.min(mw - 1, ((x * mw) / W) | 0)];
  return out;
};

/*
  Three mask buffers (the editor adds the fourth, user-edited one):
    rawAutoMask, confidenceFilteredMask, validity   (+ faceProb, the Float32 P(face-skin) map)
*/
function segmentFace(segmenter, canvas, seed, lm) {
  const W = canvas.width, H = canvas.height, N = W * H;
  const res = segmenter.segment(canvas);
  const cm = res.categoryMask;
  if (!cm) { res.close && res.close(); throw new SymmetryError('SEGMENT'); }

  // Verify the class index from the model's own label list (falls back to 3 = face-skin).
  let labels = [];
  try { labels = segmenter.getLabels() || []; } catch (e) { labels = []; }
  let faceIdx = labels.findIndex((l) => /face/i.test(l));
  const labelsOk = faceIdx >= 0;
  if (faceIdx < 0) faceIdx = CONFIG.fallbackFaceClass;

  const cats = resample(cm.getAsUint8Array().slice(), cm.width, cm.height, W, H, Uint8Array);
  let prob = null;
  const cMask = res.confidenceMasks && res.confidenceMasks[faceIdx];
  if (cMask) prob = resample(cMask.getAsFloat32Array().slice(), cMask.width, cMask.height, W, H, Float32Array);
  if (res.confidenceMasks) res.confidenceMasks.forEach((m) => m.close && m.close());
  cm.close && cm.close();
  res.close && res.close();

  const rawAutoMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) rawAutoMask[i] = cats[i] === faceIdx ? 1 : 0;
  // sharper, repeatable probability from a face crop; the whole-photo result stays as the fallback
  let fine = null;
  try { fine = faceProbability(segmenter, canvas, lm, faceIdx, FACE_OVAL); } catch (e) { fine = null; }
  if (fine) { prob = fine; for (let i = 0; i < N; i++) rawAutoMask[i] = fine[i] >= 0.5 ? 1 : 0; }
  const minP = fine ? 0.5 : CONFIG.faceConfidence;
  const hasConfidence = !!prob;
  if (!prob) { prob = new Float32Array(N); for (let i = 0; i < N; i++) prob[i] = rawAutoMask[i]; }

  const pre = new Uint8Array(N);
  for (let i = 0; i < N; i++) pre[i] = rawAutoMask[i] && prob[i] >= minP ? 1 : 0;
  const filtered = cleanMask(pre, W, H, seed.x, seed.y);

  const validity = new Uint8Array(N).fill(1);
  let sum = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    if (!filtered[i] && prob[i] > CONFIG.uncertainLow && prob[i] < minP) validity[i] = 0;
    if (filtered[i]) { sum += prob[i]; cnt++; }
  }
  // forehead above the brows depends on the hairstyle that day: shown, but left out of the score
  const browTop = Math.min(...[70, 63, 105, 66, 107, 336, 296, 334, 293, 300].map((i) => lm[i].y));
  const cut = Math.max(0, Math.min(H, Math.floor(browTop - 0.03 * (lm[152].y - lm[10].y))));
  validity.fill(0, 0, cut * W);

  return { rawAutoMask, confidenceFilteredMask: filtered, validity, faceProb: prob, maskConfidence: cnt ? sum / cnt : 0, faceClass: faceIdx, labelsOk, hasConfidence, count: cnt };
}

function landmarksInMask(lm, mask, W, H, ipd) {
  const ids = [1, 168, 6, 164, 33, 263, 61, 291, 234, 454, 152];
  const r = Math.max(2, Math.round(0.06 * ipd));
  let ok = 0;
  for (const id of ids) {
    const cx = Math.round(lm[id].x), cy = Math.round(lm[id].y); let hit = false;
    for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r) && !hit; y += 2) for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x += 2) if (mask[y * W + x]) { hit = true; break; }
    if (hit) ok++;
  }
  return ok / ids.length;
}

// same buffers as segmentFace, built from the parser's maps
function parsedBuffers(parse, W, H, lm) {
  const N = W * H, rawAutoMask = faceMaskFrom(parse.raw), filtered = faceMaskFrom(parse.labels), validity = new Uint8Array(N).fill(1);
  let sum = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    if (parse.conf[i] < 153) validity[i] = 0;                 // winning probability below 0.60
    if (filtered[i]) { sum += parse.conf[i] / 255; cnt++; }
  }
  const browTop = Math.min(...[70, 63, 105, 66, 107, 336, 296, 334, 293, 300].map((i) => lm[i].y));
  validity.fill(0, 0, Math.max(0, Math.min(H, Math.floor(browTop - 0.03 * (lm[152].y - lm[10].y)))) * W);
  return { rawAutoMask, confidenceFilteredMask: filtered, validity, faceProb: null, maskConfidence: cnt ? sum / cnt : 0, faceClass: 1, labelsOk: true, hasConfidence: true, count: cnt };
}

// data for the scan animation (never used for scoring): only the measured mirror pairs and the midline, ordered top to bottom
const KEY_POINTS = [...PAIRS.filter((p) => !p.optional).flatMap((p) => [p.l, p.r]), ANCHORS.glabella, ANCHORS.bridge, ANCHORS.nose, ANCHORS.philtrum, ANCHORS.chin];
function faceInfo(lm, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const pts = []; for (const i of KEY_POINTS) pts.push(Math.round(lm[i].x * 10) / 10, Math.round(lm[i].y * 10) / 10);
  const eye = (i) => [lm[i].x, lm[i].y];
  return { w: W, h: H, box: { cx: (x0 + x1) / 2 / W, cy: (y0 + y1) / 2 / H, w: (x1 - x0) / W, h: (y1 - y0) / H }, pts, eyes: [eye(33), eye(263)] };
}

// face silhouette (left and right edge of the mask, every few rows) for the scan animation
function maskOutline(mask, W, H) {
  const step = Math.max(2, Math.round(H / 90)), L = [], R = [];
  for (let y = 0; y < H; y += step) {
    let a = -1, b = -1; const row = y * W;
    for (let x = 0; x < W; x++) if (mask[row + x]) { a = x; break; }
    if (a < 0) continue;
    for (let x = W - 1; x >= a; x--) if (mask[row + x]) { b = x; break; }
    L.push([a, y]); R.push([b, y]);
  }
  return L.concat(R.reverse());
}

// ───────────────────────── main entry ─────────────────────────
/*
  onStage(name): 'models' | 'landmarks' | 'human' | 'straighten' | 'segment'
  Throws SymmetryError('IMAGE' | 'MODELS' | 'NO_FACE' | 'MULTI' | 'NOT_HUMAN' | 'SMALL' | 'SEGMENT').
*/
export async function analyzeFile(file, onStage = () => {}, onEvent = () => {}) {
  const img = await decodeFile(file);
  const { canvas: src, scale } = scaledCanvas(img);

  onStage('models');
  const { landmarker, parserState, loadSegmenter } = await loadModels();
  await new Promise((r) => setTimeout(r, 0));

  // ── pass 1: pose as the photo was taken, two independent roll readings ──
  onStage('landmarks');
  const first = detect(landmarker, src);
  if (!first) throw new SymmetryError('NO_FACE');
  // ── is it one real human face? (cheap geometric gate before any further work) ──
  onStage('human');
  await new Promise((r) => setTimeout(r, 0));
  const human1 = humanCheck(first.lm, src.width, src.height, { faces: first.faces });
  if (!human1.human) throw new SymmetryError(human1.reason);
  // what the scanner animates: face box + landmark dots + eye line (pixel units of the working photo)
  try { onEvent({ type: 'face', ...faceInfo(first.lm, src.width, src.height) }); } catch (e) { /* cosmetic only */ }
  const rot1 = rotationFromMatrix(first.matrix);
  const angles1 = rot1.ok ? eulerFromMatrix(first.matrix) : null;
  const eyeRoll = rollFromEyes(first.lm);
  const rollCheck = rollCrossCheck(angles1 && !angles1.gimbal ? angles1.roll : null, eyeRoll, CONFIG.rollTolerance);

  // ── straighten: ONE affine transform, only when the two readings agree ──
  onStage('straighten');
  await new Promise((r) => setTimeout(r, 0));
  let rotateBy = rollCheck.agree && Math.abs(angles1.roll) <= 45 ? angles1.roll : 0;
  if (Math.abs(rotateBy) < 0.25) rotateBy = 0;
  const T = makeRotation(src.width, src.height, rotateBy);
  const canvas = rotateBy ? applyTransform(src, T) : src;
  const W = canvas.width, H = canvas.height;

  // ── pass 2 on the straightened photo (native coordinates) + sync check against the transformed pass-1 landmarks ──
  let second = null;
  try { second = detect(landmarker, canvas); } catch (e) { second = null; }
  const mapped = first.lm.map((p) => T.fwd(p));
  const lm = second ? second.lm : mapped;
  const matrix = second ? second.matrix : null;
  const ipd = Math.hypot(lm[468].x - lm[473].x, lm[468].y - lm[473].y) || Math.hypot(lm[33].x - lm[263].x, lm[33].y - lm[263].y);
  let drift = null;
  if (second) { drift = CONFIG.driftIds.reduce((s, i) => s + Math.hypot(mapped[i].x - lm[i].x, mapped[i].y - lm[i].y), 0) / CONFIG.driftIds.length / Math.max(1, ipd); }

  try {
    onEvent({ type: 'level', tilt: rollCheck.agree ? angles1.roll : eyeRoll, angle: rotateBy, spin: -rotateBy, url: rotateBy ? canvas.toDataURL('image/jpeg', 0.86) : null, ...faceInfo(lm, W, H) });
  } catch (e) { /* cosmetic only */ }

  const rot2 = rotationFromMatrix(matrix);
  const angles = rot2.ok ? eulerFromMatrix(matrix) : (angles1 ? { ...angles1, roll: 0 } : { pitch: 0, yaw: 0, roll: 0, gimbal: false });
  // 3D correction needs a trustworthy rotation AND a consistent roll reading AND a second pass; otherwise it stays off.
  const poseReliable = !!second && rot2.ok && !angles.gimbal && rollCheck.agree;

  const cn = cheekNoseRatio(lm);
  const pose = poseFromAngles(angles, cn.ratio);
  pose.turnDir = cn.ratio > 1.08 ? cn.towards : null;                 // face is turned towards this side of the PHOTO
  pose.nodDir = pose.nod > 0 ? 'down' : 'up';                         // +nod (rotation about +x, y-up) tips the top of the head to the camera = chin down
  pose.cheekRatio = cn.ratio;
  pose.corrected = poseReliable && pose.level === 'compensate';       // the 3D correction is only claimed when it can really run
  const unrot = poseReliable ? unrotate3D(lm, matrix, ANCHORS.glabella) : null;

  // ── segmentation: raw / confidence-filtered / validity ──
  onStage('segment');
  await new Promise((r) => setTimeout(r, 0));
  let seg = null, parse = null, segmenter = null;
  if (parserState.ok) {
    try {
      parse = await runParsing({ img, srcW: src.width, srcH: src.height, T, canvas, lm });
      seg = parsedBuffers(parse, W, H, lm);
    } catch (e) { console.warn('[symmetry] parsing failed, using the basic segmenter:', e && e.message); parse = null; }
  }
  if (!parse) {
    try { segmenter = await loadSegmenter(); seg = segmentFace(segmenter, canvas, lm[ANCHORS.nose], lm); } catch (e) { seg = null; }
  }
  const usable = !!seg && seg.count > W * H * 0.01;
  let head = null;                                                   // sharp hair + face outline: shown to the person, never scored
  if (usable) { try { head = parse ? headOutlineFrom(parse.labels, W, H) : headOutline(segmenter, canvas, lm, cleanMask); } catch (e) { head = null; } }
  if (usable) { try { onEvent({ type: 'mask', w: W, h: H, outline: head || maskOutline(seg.confidenceFilteredMask, W, H) }); } catch (e) { /* cosmetic only */ } }
  const lim = usable ? landmarksInMask(lm, seg.confidenceFilteredMask, W, H, ipd) : 0;
  const human = humanCheck(lm, W, H, { faces: first.faces, landmarksInMask: lim, maskUsable: usable });
  if (!human.human) throw new SymmetryError(human.reason);
  let featureLoops = null;
  try { featureLoops = parse ? featureLoopsFrom(parse.labels, W, H, lm) : featureOutlines(canvas, lm, FEATURES); } catch (e) { featureLoops = null; }
  const empty = new Uint8Array(W * H);

  return {
    canvas, width: W, height: H, scale, transform: T, rotateBy,
    lm, unrot, ipd, ipdOrig: ipd / (scale || 1), drift,
    matrix, angles, originalAngles: angles1, eyeRoll, rollCheck, poseReliable,
    pose,
    rawAutoMask: seg ? seg.rawAutoMask : empty,
    confidenceFilteredMask: usable ? seg.confidenceFilteredMask : empty,
    validity: usable ? seg.validity : new Uint8Array(W * H).fill(1),
    faceProb: seg ? seg.faceProb : null,
    maskConfidence: usable ? seg.maskConfidence : 0, maskUsable: usable,
    segInfo: seg ? { faceClass: seg.faceClass, labelsOk: seg.labelsOk, hasConfidence: seg.hasConfidence } : null,
    landmarksInMask: lim, human, headOutline: head, featureLoops, parse,
    rollApplied: rotateBy,
  };
}
