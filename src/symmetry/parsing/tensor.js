// Pure tensor helpers: no DOM, no onnxruntime (tested in Node).
import { NC, SIZE, SWAP_LR } from './classes.js';

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

// RGBA pixels (size x size) -> NCHW float32, ImageNet normalisation. flip = mirror left/right.
export function toTensor(rgba, flip = false, size = SIZE) {
  const n = size * size, out = new Float32Array(3 * n);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const s = (y * size + (flip ? size - 1 - x : x)) * 4, d = y * size + x;
    for (let c = 0; c < 3; c++) out[c * n + d] = (rgba[s + c] / 255 - MEAN[c]) / STD[c];
  }
  return out;
}

// softmax over the channel axis, accumulated into `acc` (NC * size * size). With flip, mirrors back and swaps the l/r channels.
export function addSoftmax(acc, logits, weight = 1, flip = false, size = SIZE) {
  const n = size * size, map = Array.from({ length: NC }, (_, i) => i);
  if (flip) for (const [a, b] of SWAP_LR) { map[a] = b; map[b] = a; }
  const e = new Float64Array(NC);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, o = y * size + (flip ? size - 1 - x : x);
    let max = -Infinity, sum = 0;
    for (let c = 0; c < NC; c++) { const v = logits[c * n + i]; if (v > max) max = v; }
    for (let c = 0; c < NC; c++) { e[c] = Math.exp(logits[c * n + i] - max); sum += e[c]; }
    for (let c = 0; c < NC; c++) acc[map[c] * n + o] += (weight * e[c]) / sum;
  }
  return acc;
}

export function quantize(acc) {
  const out = new Uint8Array(acc.length);
  for (let i = 0; i < acc.length; i++) out[i] = Math.round(Math.max(0, Math.min(1, acc[i])) * 255);
  return out;
}

/*
  Square crop (in working-photo pixels) the model looks at. CelebAMask-HQ faces fill roughly this much of the frame: hair, ears and jaw
  stay inside. `lm` = landmarks in working-photo pixels.
*/
export const CROP_SCALE = 1.85;
export function faceCrop(lm) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const side = Math.max(x1 - x0, y1 - y0) * CROP_SCALE;
  return { left: (x0 + x1) / 2 - side / 2, top: (y0 + y1) / 2 - (y1 - y0) * 0.08 - side / 2, side };
}
