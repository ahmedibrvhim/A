/*
  Mirror views, drawn with the SAME affine transform as everything else (ctx is already in source-image pixel space).
  sgn +1 = the image-left side of the midline.
*/
const orient = (A, B) => (B.y < A.y ? [B, A] : [A, B]);

export function halves(ctx, A0, B0) {
  const [A, B] = orient(A0, B0);
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, nx = -uy, ny = ux, L = 6000;
  const P0 = { x: A.x - ux * L, y: A.y - uy * L }, P1 = { x: B.x + ux * L, y: B.y + uy * L };
  const poly = (sgn) => {
    ctx.beginPath(); ctx.moveTo(P0.x, P0.y); ctx.lineTo(P1.x, P1.y);
    ctx.lineTo(P1.x + sgn * nx * L, P1.y + sgn * ny * L); ctx.lineTo(P0.x + sgn * nx * L, P0.y + sgn * ny * L); ctx.closePath();
  };
  const r00 = 2 * ux * ux - 1, r01 = 2 * ux * uy, r11 = 2 * uy * uy - 1;
  return { poly, mirror: [r00, r01, r01, r11, A.x - r00 * A.x - r01 * A.y, A.y - r01 * A.x - r11 * A.y] };
}

// keepSgn +1: keep the image-left half and replace the right half by its mirror image (double-left); -1: double-right
// `pad` = how many pixels of edge extension `src` carries on every side (see padCanvas), so the photo still lines up with the midline
export function drawHalfComposite(ctx, src, mid, keepSgn, pad = 0) {
  const h = halves(ctx, mid.A, mid.B);
  ctx.drawImage(src, -pad, -pad);             // whole photo underneath, so the two soft clip edges never leave a gap on the midline
  ctx.save(); h.poly(-keepSgn); ctx.clip(); ctx.transform(...h.mirror); ctx.drawImage(src, -pad, -pad); ctx.restore();
}

// Copy of `src` grown by P pixels on every side; the new border repeats the NEAREST edge pixel (no black bars when a crop overhangs the photo).
export function padCanvas(src, P) {
  P = Math.max(0, Math.min(1200, Math.ceil(P)));
  const W = src.width, H = src.height, c = document.createElement('canvas');
  c.width = W + 2 * P; c.height = H + 2 * P;
  const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  g.drawImage(src, P, P);
  if (!P) return c;
  g.drawImage(src, 0, 0, 1, H, 0, P, P, H); g.drawImage(src, W - 1, 0, 1, H, P + W, P, P, H);
  g.drawImage(src, 0, 0, W, 1, P, 0, W, P); g.drawImage(src, 0, H - 1, W, 1, P, P + H, W, P);
  g.drawImage(src, 0, 0, 1, 1, 0, 0, P, P); g.drawImage(src, W - 1, 0, 1, 1, P + W, 0, P, P);
  g.drawImage(src, 0, H - 1, 1, 1, 0, P + H, P, P); g.drawImage(src, W - 1, H - 1, 1, 1, P + W, P + H, P, P);
  return c;
}

/*
  Mask symmetry map: for every output pixel, is the face mask present at the pixel AND at its mirror?
    both          teal   (symmetric)
    only here     red    (nothing on the other side)
  Returns an ImageData of size n x n covering the square [x0, x0+side] x [y0, y0+side] of the source image.
*/
export function maskDiffImage(mask, valid, W, H, mid, x0, y0, side, n) {
  const [A, B] = orient(mid.A, mid.B);
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const img = new ImageData(n, n), d = img.data;
  const at = (x, y) => {
    const ix = Math.round(x - 0.5), iy = Math.round(y - 0.5);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return -1;
    const i = iy * W + ix;
    return valid && !valid[i] ? -1 : mask[i] ? 1 : 0;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = x0 + ((i + 0.5) / n) * side, y = y0 + ((j + 0.5) / n) * side;
    const s = nx * (x - A.x) + ny * (y - A.y);
    const a = at(x, y), b = at(x - 2 * s * nx, y - 2 * s * ny), o = (j * n + i) * 4;
    if (a === 1 && b === 1) { d[o] = 0; d[o + 1] = 205; d[o + 2] = 175; d[o + 3] = 120; }
    else if (a === 1 && b === 0) { d[o] = 255; d[o + 1] = 40; d[o + 2] = 80; d[o + 3] = 190; }
  }
  return img;
}

/*
  Mask symmetry overlay v2 (replaces the solid teal / red blobs).
    soft bone tint          face outline that matches its mirror image
    hatched crimson         part of the face outline with nothing on the other side of the midline
    solid white line        your face outline
    dashed gold line        the same outline mirrored across the midline  (where it drifts away from the white line = asymmetry)
  Everything is computed on a n x n grid over the square [x0, x0+side] x [y0, y0+side] of the source image, softened with a small
  box blur so the edges are smooth and one-pixel speckles disappear.
  Returns { image: ImageData, match: 0..100 | null }.
*/
function boxBlur(src, n, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n), k = 2 * r + 1;
  for (let j = 0; j < n; j++) {
    let acc = 0; const row = j * n;
    for (let i = -r; i <= r; i++) acc += src[row + Math.min(n - 1, Math.max(0, i))];
    for (let i = 0; i < n; i++) {
      tmp[row + i] = acc / k;
      acc += src[row + Math.min(n - 1, i + r + 1)] - src[row + Math.max(0, i - r)];
    }
  }
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = -r; j <= r; j++) acc += tmp[Math.min(n - 1, Math.max(0, j)) * n + i];
    for (let j = 0; j < n; j++) {
      out[j * n + i] = acc / k;
      acc += tmp[Math.min(n - 1, j + r + 1) * n + i] - tmp[Math.max(0, j - r) * n + i];
    }
  }
  return out;
}
const smooth = (v, lo, hi) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };

export function maskSymmetryOverlay(mask, valid, W, H, mid, x0, y0, side, n) {
  const [A, B] = orient(mid.A, mid.B);
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const at = (x, y) => {
    const ix = Math.round(x - 0.5), iy = Math.round(y - 0.5);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return -1;
    const i = iy * W + ix;
    return valid && !valid[i] ? -1 : mask[i] ? 1 : 0;
  };
  const N = n * n, fa = new Float32Array(N), fb = new Float32Array(N), fd = new Float32Array(N), fs = new Float32Array(N);
  let inter = 0, uni = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = x0 + ((i + 0.5) / n) * side, y = y0 + ((j + 0.5) / n) * side;
    const s = nx * (x - A.x) + ny * (y - A.y);
    const a = at(x, y), b = at(x - 2 * s * nx, y - 2 * s * ny), o = j * n + i;
    if (a === 1) fa[o] = 1;
    if (b === 1) fb[o] = 1;
    if (a === 1 && b === 1) fs[o] = 1;
    if (a === 1 && b === 0) fd[o] = 1;
    if (a >= 0 && b >= 0 && (a === 1 || b === 1)) { uni++; if (a === 1 && b === 1) inter++; }
  }
  const r1 = Math.max(1, Math.round(n / 260)), r2 = Math.max(2, Math.round(n / 140));
  const ba = boxBlur(fa, n, r1), bb = boxBlur(fb, n, r1), bs = boxBlur(fs, n, r1), bd = boxBlur(fd, n, r2);
  const img = new ImageData(n, n), d = img.data, ring = Math.max(1, Math.round(n / 260)), hatch = Math.max(6, Math.round(n / 55)), dash = Math.max(8, Math.round(n / 40));
  const edge = (arr, i, j) => {
    if (arr[j * n + i] <= 0.5) return false;
    for (const [ox, oy] of [[ring, 0], [-ring, 0], [0, ring], [0, -ring]]) {
      const ii = i + ox, jj = j + oy;
      if (ii < 0 || jj < 0 || ii >= n || jj >= n || arr[jj * n + ii] <= 0.5) return true;
    }
    return false;
  };
  const put = (o, r, g, b2, a) => {   // "over" composite onto what is already there
    const A0 = d[o + 3] / 255, A1 = a / 255, Ao = A1 + A0 * (1 - A1);
    if (Ao <= 0) return;
    d[o] = (r * A1 + d[o] * A0 * (1 - A1)) / Ao; d[o + 1] = (g * A1 + d[o + 1] * A0 * (1 - A1)) / Ao; d[o + 2] = (b2 * A1 + d[o + 2] * A0 * (1 - A1)) / Ao; d[o + 3] = Ao * 255;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i, p = o * 4;
    const sa = smooth(bs[o], 0.25, 0.75), da = smooth(bd[o], 0.4, 0.7);
    if (sa > 0) put(p, 232, 222, 200, 52 * sa);                                   // matching zone: soft bone tint
    if (da > 0) {                                                                  // mismatch: hatched crimson
      const stripe = ((i + j) % hatch) < hatch * 0.42;
      put(p, 220, 20, 60, (stripe ? 205 : 82) * da);
    }
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const p = (j * n + i) * 4;
    if (((i + j) % dash) < dash * 0.55 && edge(bb, i, j)) put(p, 240, 185, 11, 235);   // mirrored outline: dashed gold
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const p = (j * n + i) * 4;
    if (edge(ba, i, j)) put(p, 255, 255, 255, 245);                                // your outline: solid white
  }
  return { image: img, match: uni > 0 ? (100 * inter) / uni : null };
}
