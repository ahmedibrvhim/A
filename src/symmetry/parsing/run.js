// Browser side of a parse: draw the face crop, run the worker, build the maps. The crop comes from the ORIGINAL photo (not the 960 px copy).
import { traceContour, smoothLoop } from '../headmask.js';
import { FEATURES } from '../features.js';
import { P, SIZE } from './classes.js';
import { components, faceMaskFrom, labelMaps, refineLabels } from './masks.js';
import { parseCrop } from './parser.js';
import { faceCrop } from './tensor.js';

export async function runParsing({ img, srcW, srcH, T, canvas, lm }) {
  const crop = faceCrop(lm), k = SIZE / crop.side;
  const c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(k, 0, 0, k, -crop.left * k, -crop.top * k);
  ctx.transform(...T.m);                                   // the same roll correction as the working canvas
  ctx.drawImage(img, 0, 0, srcW, srcH);
  const { probs, backend, ms } = await parseCrop(ctx.getImageData(0, 0, SIZE, SIZE).data);
  const W = canvas.width, H = canvas.height;
  const { labels: raw, conf } = labelMaps(probs, crop, W, H);
  const labels = refineLabels(raw, W, H);
  const d = canvas.getContext('2d').getImageData(0, 0, W, H).data, gray = new Float32Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
  // pixels of the model per pixel of the working photo: > 1 means the crop was upsampled for the model
  return { probs, raw, labels, conf, gray, crop, backend, ms, modelScale: k };
}

// one smooth vector outline of a boolean region (marching squares on the region, traced inside its bounding box)
function outlineOf(px, W) {
  let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
  for (const p of px) { const x = p % W, y = (p / W) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const n = Math.max(x1 - x0, y1 - y0) + 3, field = new Float32Array(n * n);
  for (const p of px) field[(((p / W) | 0) - y0 + 1) * n + (p % W) - x0 + 1] = 1;
  return smoothLoop(traceContour(field, n), 1).map(([x, y]) => [x + x0 - 1, y + y0 - 1]);
}

export function headOutlineFrom(labels, W, H) {
  const on = new Set([P.skin, P.brow, P.eye, P.glasses, P.ear, P.nose, P.inner, P.ulip, P.llip, P.hair]);
  const big = components(W, H, (i) => on.has(labels[i]))[0];
  return big ? outlineOf(big.px, W) : null;
}

// display outlines for the "mask" view in the same shape as features.js loops (image-left first). Missing classes keep the landmark loop.
export function featureLoopsFrom(labels, W, H, lm) {
  const out = {}, want = { brows: [[P.brow], 2], eyes: [[P.eye], 2], nose: [[P.nose], 1], mouth: [[P.ulip, P.llip, P.inner], 1] };
  for (const [id, [cls, n]] of Object.entries(want)) {
    const comps = components(W, H, (i) => cls.includes(labels[i])).slice(0, n).sort((a, b) => a.cx - b.cx);
    if (comps.length !== n) continue;
    const loops = comps.map((q) => outlineOf(q.px, W));
    if (loops.every((l) => l.length > 6) && FEATURES.some((f) => f.id === id)) out[id] = loops;
  }
  return out;
}

export { faceMaskFrom };
