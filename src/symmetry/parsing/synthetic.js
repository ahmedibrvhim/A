// A drawn face with exactly known geometry, for tests. bend(t) = horizontal offset of the nose centre in IPD (t: 0 root .. 1 tip).
import { P } from './classes.js';

export const W = 400, H = 500, IPD = 120, CX = 200, Y_ROOT = 190, Y_TIP = 280;

export function syntheticFace({ bend = () => 0, maskFromT = 0, eyeScaleR = 1, cornerDropR = 0, chinShift = 0 } = {}) {
  const labels = new Uint8Array(W * H), gray = new Float32Array(W * H).fill(40), conf = new Uint8Array(W * H).fill(250);
  const each = (fn) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) fn(x + 0.5, y + 0.5, y * W + x); };
  const ell = (x, y, cx, cy, a, b) => ((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 <= 1;
  const set = (i, c, g) => { labels[i] = c; gray[i] = g; };
  each((x, y, i) => {
    const jawX = y > 330 ? CX + chinShift * IPD * Math.min(1, (y - 330) / 80) : CX;
    if (ell(x, y, jawX, 250, 130, 170)) set(i, P.skin, 150);
    else if (y > 380 && Math.abs(x - CX) < 70) set(i, P.neck, 120);
    for (const [ex, k, dy] of [[140, 1, 0], [260, eyeScaleR, 0]]) {
      if (ell(x, y, ex, 200 + dy, 24 * k, 9 * k)) set(i, P.eye, 90);
      if (ell(x, y, ex, 174, 30, 5)) set(i, P.brow, 70);
    }
    // mouth: two lips, right corner optionally dropped
    const tx = (x - CX) / 46;
    if (Math.abs(tx) <= 1) {
      const my = 335 + (tx > 0 ? tx * cornerDropR * IPD : 0), h = 11 * (1 - tx * tx) + 1;
      if (y >= my - h && y < my) set(i, P.ulip, 100); else if (y >= my && y < my + h) set(i, P.llip, 110);
    }
    // nose: soft shaded dorsum whose centre follows bend(t)
    if (y >= Y_ROOT && y <= Y_TIP + 14) {
      const t = Math.max(0, Math.min(1, (y - Y_ROOT) / (Y_TIP - Y_ROOT))), c = CX + bend(t) * IPD, half = 14 + 12 * t * t, d = x - c;
      if (Math.abs(d) < half + 14) gray[i] = 150 + 60 * Math.exp(-((d / (half * 0.55)) ** 2)) - 55 * Math.exp(-(((Math.abs(d) - half) / 5) ** 2));
      if (Math.abs(d) <= half && t >= maskFromT) labels[i] = P.nose;
      if (y > Y_TIP + 2 && y < Y_TIP + 10 && Math.abs(Math.abs(d) - 11) < 5) set(i, P.nose, 30);        // nostrils
    }
  });
  const lm = Array.from({ length: 478 }, () => ({ x: CX, y: 250, z: 0 }));
  const put = (id, x, y) => { lm[id] = { x, y, z: 0 }; };
  put(10, CX, 90); put(168, CX, Y_ROOT); put(152, CX, 420); put(1, CX, Y_TIP); put(2, CX, 292); put(0, CX, 322); put(13, CX, 335); put(14, CX, 336); put(17, CX, 348);
  put(33, 116, 200); put(133, 164, 200); put(159, 140, 191); put(145, 140, 209); put(362, 236, 200); put(263, 284, 200); put(386, 260, 191); put(374, 260, 209);
  [70, 63, 105, 66, 107].forEach((id, i) => put(id, 112 + i * 14, 174)); [300, 293, 334, 296, 336].forEach((id, i) => put(id, 288 - i * 14, 174));
  put(61, 154, 335); put(291, 246, 335); put(93, 76, 280); put(323, 324, 280); put(172, 100, 350); put(397, 300, 350);
  const axis = { A: { x: CX, y: 90 }, B: { x: CX, y: 420 } };
  return { labels, gray, conf, W, H, lm, axis, ipd: IPD, pose: { turn: 0, nod: 0 }, lighting: { unevenness: 0 } };
}
