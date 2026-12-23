/*
  Probability maps -> anatomical label maps at photo resolution. Pure functions (tested in Node).
    raw      argmax of the bilinearly resampled probabilities. Never modified afterwards.
    refined  raw + class-aware removal of stray blobs. NOTHING is filled, smoothed or mirrored, so openings (eyes, nostrils, mouth)
             and real asymmetries stay exactly as the model saw them.
    conf     probability of the winning part, 0..255 (for merged left/right classes the two channels are summed).
*/
import { FACE_PARTS, MODEL_TO_PART, N_PARTS, NC, P, SIZE } from './classes.js';

// probs: Uint8Array(NC*n*n) over `crop` {left, top, side}; returns maps of W x H (outside the crop = background)
export function labelMaps(probs, crop, W, H, n = SIZE) {
  const labels = new Uint8Array(W * H), conf = new Uint8Array(W * H).fill(255), k = n / crop.side;
  const plane = n * n, acc = new Float32Array(N_PARTS);
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5 - crop.top) * k - 0.5;
    if (fy < -0.5 || fy > n - 0.5) continue;
    const cy = Math.max(0, Math.min(n - 1, fy)), y0 = Math.min(n - 2, cy | 0), dy = cy - y0;
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5 - crop.left) * k - 0.5;
      if (fx < -0.5 || fx > n - 0.5) continue;
      const cx = Math.max(0, Math.min(n - 1, fx)), x0 = Math.min(n - 2, cx | 0), dx = cx - x0, o = y0 * n + x0;
      const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
      acc.fill(0);
      for (let c = 0; c < NC; c++) {
        const b = c * plane + o;
        const v = probs[b] * w00 + probs[b + 1] * w10 + probs[b + n] * w01 + probs[b + n + 1] * w11;
        acc[MODEL_TO_PART[c]] += v;
      }
      let best = 0, bv = acc[0];
      for (let j = 1; j < N_PARTS; j++) if (acc[j] > bv) { bv = acc[j]; best = j; }
      labels[y * W + x] = best; conf[y * W + x] = Math.min(255, Math.round(bv));
    }
  }
  return { labels, conf };
}

// 4-connected components of one predicate
export function components(W, H, test) {
  const seen = new Uint8Array(W * H), stack = new Int32Array(W * H), out = [];
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || !test(s)) continue;
    const px = []; let sp = 0, sx = 0, sy = 0; stack[sp++] = s; seen[s] = 1;
    while (sp) {
      const p = stack[--sp], x = p % W, y = (p / W) | 0;
      px.push(p); sx += x; sy += y;
      if (x > 0 && !seen[p - 1] && test(p - 1)) { seen[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < W - 1 && !seen[p + 1] && test(p + 1)) { seen[p + 1] = 1; stack[sp++] = p + 1; }
      if (y > 0 && !seen[p - W] && test(p - W)) { seen[p - W] = 1; stack[sp++] = p - W; }
      if (y < H - 1 && !seen[p + W] && test(p + W)) { seen[p + W] = 1; stack[sp++] = p + W; }
    }
    out.push({ px, size: px.length, cx: sx / px.length, cy: sy / px.length });
  }
  return out.sort((a, b) => b.size - a.size);
}

// how many separate blobs of a class are anatomically possible, and the smallest share of the largest one that is kept
const KEEP = { [P.skin]: [6, 0.02], [P.brow]: [4, 0.12], [P.eye]: [2, 0.15], [P.ear]: [2, 0.08], [P.nose]: [1, 1], [P.inner]: [3, 0.08], [P.ulip]: [2, 0.12], [P.llip]: [2, 0.12], [P.neck]: [3, 0.05], [P.glasses]: [6, 0.03] };

export function refineLabels(raw, W, H) {
  const out = Uint8Array.from(raw);
  for (const [cls, [max, share]] of Object.entries(KEEP)) {
    const c = +cls, comps = components(W, H, (p) => raw[p] === c);
    comps.forEach((q, i) => {
      if (i < max && q.size >= share * comps[0].size && q.size >= 4) return;
      for (const p of q.px) out[p] = neighbourLabel(raw, W, H, p, c);      // a stray blob takes what surrounds it, not background
    });
  }
  return out;
}
function neighbourLabel(raw, W, H, p, c) {
  const x = p % W, y = (p / W) | 0;
  for (let r = 1; r < 24; r++) for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]]) {
    const xx = x + dx, yy = y + dy;
    if (xx >= 0 && yy >= 0 && xx < W && yy < H && raw[yy * W + xx] !== c) return raw[yy * W + xx];
  }
  return P.bg;
}

/*
  The face-skin mask the existing mask IoU, quality gate and editor work on. Built from the face parts; holes that are part of a face
  (eyes behind glasses) stay open unless the parser gave them a face class.
*/
export function faceMaskFrom(labels) {
  const face = new Set(FACE_PARTS), out = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) out[i] = face.has(labels[i]) ? 1 : 0;
  return out;
}

// side of a pixel / point relative to the midline A->B: 'L' = image-left, 'R' = image-right
export function signedOffset(mid, x, y) {
  let { A, B } = mid; if (B.y < A.y) [A, B] = [B, A];
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
  return ((x - A.x) * dy - (y - A.y) * dx) / len;          // > 0 : image-right of the line
}
export const sideOf = (mid, x, y) => (signedOffset(mid, x, y) < 0 ? 'L' : 'R');
