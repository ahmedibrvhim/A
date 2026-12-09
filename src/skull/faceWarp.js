/*
  Face renderers for the talking skull. Both draw a small patch on a 512x512 canvas that sits on top of /skull-base.png.

  MOUTH  public/skull-mouth2.webp holds 32 pre-made jaw frames (0 = closed ... 31 = wide open). The jaw drops along a curve, so the
         opening is lens-shaped (corners nearly closed) with a shaded inside. On top of that the patch is squeezed or stretched sideways
         by a smooth warp ("width"), which is what makes the different letters:
             open + width 1.0  -> A      open + narrow -> O      small + very narrow -> U / W
             medium + wide     -> E      small + widest -> I / EE      teeth just apart -> S, T, F ...
  BROWS  the neutral brow area of the base skull is bent in real time. Each brow has its own 4 numbers, so they can move on their own
         (one raised, one lowered, ...):  r = raise (-1 .. 1.5)   t = inner end up(+) / down(-)   q = squint   f = flare (sockets open)
*/

const smooth = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
function pixels(img, sx, sy, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, sx, sy, w, h, 0, 0, w, h);
  return x.getImageData(0, 0, w, h);
}

// ------------------------------------------------------------------ mouth
export const MOUTH = { N: 32, COLS: 8, W: 240, H: 172, X: 150, Y: 340, CX: 119.5, R: 120 };

export function createMouth() {
  const { N, COLS, W, H, X, Y, CX, R } = MOUTH;
  let sheet = null;                       // Uint8ClampedArray of the whole sheet (pixel mode: full squeeze/stretch)
  let simg = null;                        // the sheet as an image (image mode: used if the browser blocks pixel access; no squeeze)
  let legacy = null;                      // the old 11-frame strip (last resort, if the new sheet is missing)
  const SW = COLS * W;
  const out = new ImageData(W, H);
  // how strongly the sideways warp acts on each row: nothing at the top of the patch (so it joins the static skull), full from the upper teeth down
  const wy = new Float32Array(H);
  for (let y = 0; y < H; y++) wy[y] = smooth((y - 4) / 24);

  const useSheet = (img) => {
    try { sheet = pixels(img, 0, 0, SW, (N / COLS) * H).data; } catch (e) { simg = img; console.warn('skull mouth: pixel access blocked, drawing without the vowel squeeze', e); }
    return true;
  };
  const ready = loadImage('/skull-mouth3.webp?v=4').then(useSheet)
    .catch(() => loadImage('/skull-mouth2.webp?v=3').then(useSheet))
    .catch(() => loadImage('/skull-mouth.png?v=2').then((img) => { legacy = img; console.warn('skull mouth: new sheets missing, using the old strip'); return true; }))
    .catch(() => false);

  // open 0..1 (jaw), width ~0.6 .. 1.15 (1 = normal). Returns false when nothing could be drawn yet (sheet still loading).
  function draw(ctx, open, width) {
    const k = Math.max(0, Math.min(N - 1, Math.round(open * (N - 1))));
    if (legacy) {
      const j = Math.round(open * 10);
      ctx.clearRect(170, 376, 200, 136); ctx.drawImage(legacy, j * 200, 0, 200, 136, 170, 376, 200, 136);
      return true;
    }
    const ox = (k % COLS) * W, oy = ((k / COLS) | 0) * H;
    if (simg) { ctx.clearRect(X, Y, W, H); ctx.drawImage(simg, ox, oy, W, H, X, Y, W, H); return true; }
    if (!sheet) return false;
    const d = out.data;
    if (Math.abs(width - 1) < 0.004) {
      for (let y = 0; y < H; y++) {
        const s = ((oy + y) * SW + ox) * 4;
        d.set(sheet.subarray(s, s + W * 4), y * W * 4);
      }
    } else {
      for (let y = 0; y < H; y++) {
        const g = 1 + (width - 1) * wy[y], a = 1 / g, b = 1 - a;
        const rowS = ((oy + y) * SW + ox) * 4, rowD = y * W * 4;
        for (let x = 0; x < W; x++) {
          const dx = x + 0.5 - CX, t = Math.min(1, Math.abs(dx) / R);
          let sx = CX + dx * (a + b * smooth(t)) - 0.5;            // where in the sheet this pixel comes from
          if (sx < 0) sx = 0; else if (sx > W - 1.001) sx = W - 1.001;
          const x0 = sx | 0, f = sx - x0, p0 = rowS + x0 * 4, p1 = p0 + 4, o = rowD + x * 4;
          d[o]     = sheet[p0]     + (sheet[p1]     - sheet[p0])     * f;
          d[o + 1] = sheet[p0 + 1] + (sheet[p1 + 1] - sheet[p0 + 1]) * f;
          d[o + 2] = sheet[p0 + 2] + (sheet[p1 + 2] - sheet[p0 + 2]) * f;
          d[o + 3] = sheet[p0 + 3] + (sheet[p1 + 3] - sheet[p0 + 3]) * f;
        }
      }
    }
    ctx.putImageData(out, X, Y);
    return true;
  }
  const clear = (ctx) => ctx.clearRect(X, Y, W, H);
  return { ready, draw, clear };
}

// ------------------------------------------------------------------ brows
export const BROWS = { X: 145, Y: 203, W: 240, H: 120 };

export function createBrows() {
  const { X, Y, W, H } = BROWS;
  let neutral = null;
  const out = new ImageData(W, H);
  // per-column constants (nose line at x = 120 stays still so the two brows join seamlessly, the outer edge stays still too)
  const win = new Float32Array(W), inner = new Float32Array(W), outer = new Float32Array(W), arch = new Float32Array(W), side = new Int8Array(W);
  for (let x = 0; x < W; x++) {
    const ux = Math.abs(x + 0.5 - 120) / 120;
    win[x] = smooth(ux / 0.18) * smooth((1 - ux) / 0.25);
    inner[x] = Math.max(0, Math.min(1, 1 - ux * 1.3));
    outer[x] = Math.max(0, Math.min(1, ux * 1.3 - 0.2));
    arch[x] = 0.6 + 0.4 * Math.sin(Math.PI * Math.min(1, ux));
    side[x] = x < 120 ? 0 : 1;
  }
  // each brow has its own band: the left socket sits lower (and mostly under the hair), so it is centred lower and moved a bit more
  const YC = [64, 58], SIG = [27, 28], GAIN = [1.15, 1.0];
  const wyS = [new Float32Array(H), new Float32Array(H)];
  for (let sd = 0; sd < 2; sd++) for (let y = 0; y < H; y++) { const v = (y - YC[sd]) / SIG[sd]; wyS[sd][y] = Math.exp(-v * v) * GAIN[sd]; }

  const ready = loadImage('/skull-base.png').then((img) => { neutral = pixels(img, X, Y, W, H).data; out.data.set(neutral); return true; }).catch(() => false);

  // L and R: { r, t, q, f }. Returns false when nothing is bent (caller may then clear the canvas).
  function draw(ctx, L, R) {
    if (!neutral) return false;
    const P = [L, R];
    const big = (p) => Math.abs(p.r) + Math.abs(p.t) + Math.abs(p.q) + Math.abs(p.f) > 0.01;
    if (!big(L) && !big(R)) return false;
    const d = out.data;
    for (let y = 0; y < H; y++) {
      if (wyS[0][y] < 0.004 && wyS[1][y] < 0.004) { const s = y * W * 4; d.set(neutral.subarray(s, s + W * 4), s); continue; }
      for (let x = 0; x < W; x++) {
        const sd = side[x], p = P[sd], w = wyS[sd][y], wx = win[x], yc = y - YC[sd];
        const dy = w * wx * (-(p.r * 14 * arch[x] + p.t * 13 * (inner[x] - outer[x])) + (p.q * 0.16 - p.f * 0.10) * yc);
        let sy = y - dy; if (sy < 0) sy = 0; else if (sy > H - 1.001) sy = H - 1.001;
        const y0 = sy | 0, f = sy - y0, p0 = (y0 * W + x) * 4, p1 = p0 + W * 4, o = (y * W + x) * 4;
        d[o]     = neutral[p0]     + (neutral[p1]     - neutral[p0])     * f;
        d[o + 1] = neutral[p0 + 1] + (neutral[p1 + 1] - neutral[p0 + 1]) * f;
        d[o + 2] = neutral[p0 + 2] + (neutral[p1 + 2] - neutral[p0 + 2]) * f;
        d[o + 3] = 255;
      }
    }
    ctx.putImageData(out, X, Y);
    return true;
  }
  const clear = (ctx) => ctx.clearRect(X, Y, W, H);
  return { ready, draw, clear };
}
