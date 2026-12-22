/*
  High-resolution HEAD outline (hair + face). Display only: nothing here is used for the score.

  The segmentation model works on a 256 px input, so on a whole photo the head gets only a few of those pixels and the edge is blocky.
    1. run the model again on a square crop around the head (all of its pixels are spent on the head)
    2. guided filter: the soft probability map is snapped to the real edges of the photo
    3. keep the blob under the nose, fill holes, trace the 0.5 level between pixels (marching squares), smooth lightly
*/

// mean over a (2r+1) square, clamped at the borders (summed-area table)
function boxMean(src, n, r) {
  const sat = new Float64Array((n + 1) * (n + 1)), out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    let row = 0;
    for (let x = 0; x < n; x++) { row += src[y * n + x]; sat[(y + 1) * (n + 1) + x + 1] = sat[y * (n + 1) + x + 1] + row; }
  }
  for (let y = 0; y < n; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(n, y + r + 1);
    for (let x = 0; x < n; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(n, x + r + 1);
      out[y * n + x] = (sat[y1 * (n + 1) + x1] - sat[y0 * (n + 1) + x1] - sat[y1 * (n + 1) + x0] + sat[y0 * (n + 1) + x0]) / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

// guide and p are n x n, values 0..1
export function guidedFilter(guide, p, n, r = 6, eps = 1e-3) {
  const N = n * n, gp = new Float32Array(N), gg = new Float32Array(N);
  for (let i = 0; i < N; i++) { gp[i] = guide[i] * p[i]; gg[i] = guide[i] * guide[i]; }
  const mg = boxMean(guide, n, r), mp = boxMean(p, n, r), mgp = boxMean(gp, n, r), mgg = boxMean(gg, n, r);
  const a = new Float32Array(N), b = new Float32Array(N);
  for (let i = 0; i < N; i++) { a[i] = (mgp[i] - mg[i] * mp[i]) / (mgg[i] - mg[i] * mg[i] + eps); b[i] = mp[i] - a[i] * mg[i]; }
  const ma = boxMean(a, n, r), mb = boxMean(b, n, r), q = new Float32Array(N);
  for (let i = 0; i < N; i++) q[i] = Math.max(0, Math.min(1, ma[i] * guide[i] + mb[i]));
  return q;
}

// closed loops of the 0.5 level of a soft n x n field (outside the field counts as 0); returns the longest loop as [[x, y], ...]
export function traceContour(field, n) {
  const at = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : field[y * n + x]);
  const pts = new Map(), links = new Map();
  const edge = (x0, y0, x1, y1) => {
    const key = x0 + ',' + y0 + ',' + x1 + ',' + y1;
    if (!pts.has(key)) { const a = at(x0, y0), b = at(x1, y1), t = (0.5 - a) / (b - a); pts.set(key, [x0 + (x1 - x0) * t + 0.5, y0 + (y1 - y0) * t + 0.5]); }
    return key;
  };
  const link = (a, b) => { (links.get(a) || links.set(a, []).get(a)).push(b); (links.get(b) || links.set(b, []).get(b)).push(a); };
  for (let y = -1; y < n; y++) for (let x = -1; x < n; x++) {
    const tl = at(x, y) >= 0.5, tr = at(x + 1, y) >= 0.5, br = at(x + 1, y + 1) >= 0.5, bl = at(x, y + 1) >= 0.5;
    const cross = [];
    if (tl !== tr) cross.push(edge(x, y, x + 1, y));
    if (tr !== br) cross.push(edge(x + 1, y, x + 1, y + 1));
    if (bl !== br) cross.push(edge(x, y + 1, x + 1, y + 1));
    if (tl !== bl) cross.push(edge(x, y, x, y + 1));
    if (cross.length === 2) link(cross[0], cross[1]);
    else if (cross.length === 4) { link(cross[0], cross[1]); link(cross[2], cross[3]); }
  }
  const seen = new Set();
  let best = [];
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let cur = start;
    while (cur !== undefined && !seen.has(cur)) { seen.add(cur); loop.push(pts.get(cur)); cur = links.get(cur).find((k) => !seen.has(k)); }
    if (loop.length > best.length) best = loop;
  }
  return best;
}

export function smoothLoop(loop, r = 3) {
  const m = loop.length;
  if (m < 2 * r + 1) return loop;
  return loop.map((_, i) => {
    let x = 0, y = 0;
    for (let k = -r; k <= r; k++) { const p = loop[(i + k + m) % m]; x += p[0]; y += p[1]; }
    return [x / (2 * r + 1), y / (2 * r + 1)];
  });
}

const SIZE = 512;

// canvas = the straightened photo, lm = its landmarks in pixels, clean = the pipeline's "one blob, no holes" helper
export function headOutline(segmenter, canvas, lm, clean) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const side = Math.max(y1 - y0, x1 - x0) * 2.1;
  const left = (x0 + x1) / 2 - side / 2, top = (y0 + y1) / 2 - (y1 - y0) * 0.15 - side / 2, k = SIZE / side;
  const crop = document.createElement('canvas'); crop.width = SIZE; crop.height = SIZE;
  const ctx = crop.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, -left * k, -top * k, canvas.width * k, canvas.height * k);

  let labels = [];
  try { labels = segmenter.getLabels() || []; } catch (e) { labels = []; }
  const find = (re, fallback) => { const i = labels.findIndex((l) => re.test(l)); return i >= 0 ? i : fallback; };
  const res = segmenter.segment(crop);
  const masks = res.confidenceMasks || [];
  const prob = new Float32Array(SIZE * SIZE);
  let got = 0;
  for (const idx of [find(/hair/i, 1), find(/face/i, 3)]) {
    const m = masks[idx];
    if (!m) continue;
    const data = m.getAsFloat32Array(), mw = m.width, mh = m.height;
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {          // bilinear: no staircase edges
      const fx = Math.max(0, Math.min(mw - 1, ((x + 0.5) * mw) / SIZE - 0.5)), fy = Math.max(0, Math.min(mh - 1, ((y + 0.5) * mh) / SIZE - 0.5));
      const ix = Math.min(mw - 2, fx | 0), iy = Math.min(mh - 2, fy | 0), dx = fx - ix, dy = fy - iy, o = iy * mw + ix;
      prob[y * SIZE + x] += (data[o] * (1 - dx) + data[o + 1] * dx) * (1 - dy) + (data[o + mw] * (1 - dx) + data[o + mw + 1] * dx) * dy;
    }
    got++;
  }
  masks.forEach((m) => m.close && m.close());
  if (res.categoryMask && res.categoryMask.close) res.categoryMask.close();
  res.close && res.close();
  if (got < 2) return null;

  const rgb = ctx.getImageData(0, 0, SIZE, SIZE).data, guide = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < guide.length; i++) guide[i] = (0.299 * rgb[4 * i] + 0.587 * rgb[4 * i + 1] + 0.114 * rgb[4 * i + 2]) / 255;
  const soft = guidedFilter(guide, prob, SIZE);
  const bin = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < bin.length; i++) bin[i] = soft[i] >= 0.5 ? 1 : 0;
  const one = clean(bin, SIZE, SIZE, (lm[1].x - left) * k, (lm[1].y - top) * k);
  let count = 0;
  for (let i = 0; i < bin.length; i++) {
    if (one[i]) { count++; soft[i] = Math.max(soft[i], 0.5); }              // filled holes stay inside
    else soft[i] = Math.min(soft[i], 0.49);                                 // other blobs stay outside
  }
  if (count < SIZE * SIZE * 0.03) return null;
  return smoothLoop(traceContour(soft, SIZE)).map(([x, y]) => [Math.round((left + x / k) * 10) / 10, Math.round((top + y / k) * 10) / 10]);
}
