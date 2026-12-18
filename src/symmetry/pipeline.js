/*
  Vision pipeline. 100% in the browser: the photo never leaves the device (only the model files are downloaded).

  1. decode + downscale the selfie
  2. FaceLandmarker (478 pts + 4x4 facial transformation matrix) -> pitch / yaw / roll
  3. rotate the image by -roll so the eye line is horizontal, then run the landmarker again on the straightened image
  4. ImageSegmenter (selfie_multiclass_256x256) -> binary face-skin mask on the straightened image
  5. pose gate (turn / nod / cheek-to-nose ratio) + 3D landmark un-rotation offsets

  @mediapipe/tasks-vision is loaded lazily (dynamic import), so the rest of the site pays nothing for it.
*/
import { ANCHORS, cheekNoseRatio, eulerFromMatrix, poseFromAngles, unrotateLandmarks, DEG } from './math.js';

// Keep this version equal to the one pinned in package.json: the WASM runtime must match the JS bundle.
export const TASKS_VISION_VERSION = '1.4.0';
export const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
export const FACE_LANDMARKER_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
export const SEGMENTER_URL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';

const MAX_SIDE = 960;                 // working resolution (longest side) of the straightened image / mask
const FACE_SKIN_CLASS = 3;            // selfie_multiclass: 0 background, 1 hair, 2 body-skin, 3 face-skin, 4 clothes, 5 others
const BG = '#0b0c0f';

export class SymmetryError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// ───────────────────────── models (created once, reused) ─────────────────────────
let modelsPromise = null;
export function loadModels() {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      const { FilesetResolver, FaceLandmarker, ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
      // CPU (XNNPACK) delegate: slower than GPU on paper but identical results on every phone / browser, and fast enough for one photo.
      const landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_LANDMARKER_URL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 1,
        outputFacialTransformationMatrixes: true,
        outputFaceBlendshapes: false,
      });
      const segmenter = await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: SEGMENTER_URL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      });
      return { landmarker, segmenter };
    })().catch((e) => { modelsPromise = null; throw new SymmetryError('MODELS', e && e.message); });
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
  const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = BG; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// Rotate by `deg` (canvas convention: positive = clockwise on screen) on an enlarged canvas so nothing is cropped.
function rotateCanvas(src, deg) {
  const W = src.width, H = src.height, rad = deg / DEG;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const nw = Math.round(W * Math.abs(cos) + H * Math.abs(sin)), nh = Math.round(W * Math.abs(sin) + H * Math.abs(cos));
  const c = document.createElement('canvas'); c.width = nw; c.height = nh;
  const ctx = c.getContext('2d');
  ctx.fillStyle = BG; ctx.fillRect(0, 0, nw, nh);
  ctx.translate(nw / 2, nh / 2); ctx.rotate(rad); ctx.drawImage(src, -W / 2, -H / 2);
  const map = (p) => ({ x: nw / 2 + (p.x - W / 2) * cos - (p.y - H / 2) * sin, y: nh / 2 + (p.x - W / 2) * sin + (p.y - H / 2) * cos });
  return { canvas: c, map };
}

const toPx = (norm, W, H) => norm.map((p) => ({ x: p.x * W, y: p.y * H, z: (p.z || 0) * W }));   // z shares x's scale

function detect(landmarker, canvas) {
  const res = landmarker.detect(canvas);
  if (!res.faceLandmarks || !res.faceLandmarks.length) return null;
  const mats = res.facialTransformationMatrixes || [];
  return {
    lm: toPx(res.faceLandmarks[0], canvas.width, canvas.height),
    matrix: mats[0] ? Array.from(mats[0].data) : null,
  };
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
  let keep = 0;
  const sx = Math.max(0, Math.min(W - 1, Math.round(seedX))), sy = Math.max(0, Math.min(H - 1, Math.round(seedY)));
  keep = label[sy * W + sx];
  if (!keep) { let best = 0; for (let i = 1; i <= n; i++) if (sizes[i] > best) { best = sizes[i]; keep = i; } }
  const out = new Uint8Array(N);
  for (let p = 0; p < N; p++) out[p] = label[p] === keep ? 1 : 0;

  // holes = background pixels that cannot reach the image border
  label.fill(0);
  let id = 0;
  const border = (p) => { const x = p % W, y = (p / W) | 0; return x === 0 || y === 0 || x === W - 1 || y === H - 1; };
  for (let p = 0; p < N; p++) if (!out[p] && !label[p] && border(p)) { id++; flood(p, id, out, 0); }
  for (let p = 0; p < N; p++) if (!out[p] && !label[p]) out[p] = 1;
  return out;
}

function segmentFace(segmenter, canvas, seed) {
  const W = canvas.width, H = canvas.height;
  const res = segmenter.segment(canvas);
  const cm = res.categoryMask;
  if (!cm) { res.close && res.close(); throw new SymmetryError('SEGMENT'); }
  const cats = cm.getAsUint8Array().slice();       // copy: the original lives in WASM memory
  const mw = cm.width, mh = cm.height;
  res.close && res.close();
  const raw = new Uint8Array(W * H);
  if (mw === W && mh === H) { for (let i = 0; i < raw.length; i++) raw[i] = cats[i] === FACE_SKIN_CLASS ? 1 : 0; }
  else {                                            // safety: nearest-neighbour resample to the working size
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw[y * W + x] = cats[Math.min(mh - 1, (y * mh / H) | 0) * mw + Math.min(mw - 1, (x * mw / W) | 0)] === FACE_SKIN_CLASS ? 1 : 0;
  }
  return cleanMask(raw, W, H, seed.x, seed.y);
}

// ───────────────────────── main entry ─────────────────────────
/*
  onStage(name): 'models' | 'landmarks' | 'straighten' | 'segment'   (so the UI can tell the person what is happening)
  Resolves with everything the editor needs. Throws SymmetryError('IMAGE' | 'MODELS' | 'NO_FACE' | 'SEGMENT').
*/
export async function analyzeFile(file, onStage = () => {}) {
  const img = await decodeFile(file);
  const src = scaledCanvas(img);

  onStage('models');
  const { landmarker, segmenter } = await loadModels();
  await new Promise((r) => setTimeout(r, 0));       // let the UI paint the new stage before the heavy synchronous work

  // ── pass 1: pose of the photo as it was taken ──
  onStage('landmarks');
  const first = detect(landmarker, src);
  if (!first) throw new SymmetryError('NO_FACE');
  const angles1 = first.matrix ? eulerFromMatrix(first.matrix) : { pitch: 0, yaw: 0, roll: 0 };

  // ── straighten: rotate by -roll so the inter-ocular line is level ──
  onStage('straighten');
  await new Promise((r) => setTimeout(r, 0));
  // matrix roll is y-up counter-clockwise; canvas rotation is y-down clockwise -> rotate by +roll to undo it.
  // The eye line measured directly from the landmarks must agree with the matrix; if it does not (bad matrix), trust the eyes.
  const e1 = first.lm[33], e2 = first.lm[263];
  const eyeAngle = Math.atan2(e2.y - e1.y, e2.x - e1.x) * DEG;          // 0 when the eye line is already horizontal
  let rotateBy = angles1.roll;
  if (!first.matrix || Math.abs(-eyeAngle - angles1.roll) > 3) rotateBy = -eyeAngle;
  if (Math.abs(rotateBy) > 45) rotateBy = -eyeAngle;                     // never flip the photo on a nonsense reading
  let canvas = src, mapPoint = (p) => p;
  if (Math.abs(rotateBy) >= 0.25) { const r = rotateCanvas(src, rotateBy); canvas = r.canvas; mapPoint = r.map; }

  // ── pass 2: landmarks + pose on the straightened image (native coordinates, no rotating of points) ──
  let second = null;
  try { second = detect(landmarker, canvas); } catch (e) { second = null; }
  const W = canvas.width, H = canvas.height;
  const lm = second ? second.lm : first.lm.map((p) => ({ ...mapPoint(p), z: p.z }));
  const matrix = (second && second.matrix) || first.matrix;
  const angles = matrix ? eulerFromMatrix(matrix) : angles1;
  if (!second && first.matrix) angles.roll = 0;

  // ── pose gate ──
  const cn = cheekNoseRatio(lm);
  const pose = poseFromAngles(angles, cn.ratio);
  // direction advice, described in terms of the PHOTO (not the person) so it is never ambiguous
  const turnDir = cn.ratio > 1.08 ? cn.towards : null;                     // face is turned towards this side of the photo
  // positive nod (rotation about +x in y-up space) tips the top of the head towards the camera = chin down
  const nodDir = pose.nod > 0 ? 'down' : 'up';
  const unrot = matrix ? unrotateLandmarks(lm, matrix, ANCHORS.glabella) : null;

  // ── segmentation ──
  onStage('segment');
  await new Promise((r) => setTimeout(r, 0));
  const nose = lm[ANCHORS.nose];
  let mask = null;
  try { mask = segmentFace(segmenter, canvas, nose); } catch (e) { mask = null; }
  let count = 0; if (mask) for (let i = 0; i < mask.length; i++) count += mask[i];
  const usable = !!mask && count > W * H * 0.01;

  return {
    canvas, width: W, height: H, lm, unrot,
    mask: usable ? mask : new Uint8Array(W * H), maskUsable: usable,
    matrix, angles, originalAngles: angles1, rollApplied: Math.abs(rotateBy) >= 0.25 ? rotateBy : 0,
    pose: { ...pose, turnDir, nodDir, cheekRatio: cn.ratio },
  };
}
