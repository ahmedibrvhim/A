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
export function drawHalfComposite(ctx, src, mid, keepSgn) {
  const h = halves(ctx, mid.A, mid.B);
  ctx.save(); h.poly(keepSgn); ctx.clip(); ctx.drawImage(src, 0, 0); ctx.restore();
  ctx.save(); h.poly(-keepSgn); ctx.clip(); ctx.transform(...h.mirror); ctx.drawImage(src, 0, 0); ctx.restore();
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
