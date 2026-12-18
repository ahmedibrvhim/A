/*
  Turns a pipeline result into the editable session the canvas works on: pins, pose offsets, midline, crop box.
*/
import { ANCHORS, PAIRS, searchMidline } from './math.js';

export function createSession(a) {
  const { width: W, height: H, lm, unrot, mask } = a;

  // Pins. Left/right are decided from the actual x positions, so the pair order in PAIRS can never flip the maths.
  const pins = PAIRS.map((p) => {
    let li = p.l, ri = p.r;
    if (lm[li].x > lm[ri].x) [li, ri] = [ri, li];
    const l = { x: lm[li].x, y: lm[li].y }, r = { x: lm[ri].x, y: lm[ri].y };
    // pose compensation = where the 3D un-rotation (R^T) moves this landmark, kept as an offset so the pin itself stays on the photo feature
    const off = (i) => (unrot ? { x: unrot[i].x - lm[i].x, y: unrot[i].y - lm[i].y } : { x: 0, y: 0 });
    return { id: p.id, region: p.region, l, r, dl: off(li), dr: off(ri) };
  });

  // Midline: first guess from glabella / nose tip / philtrum, then the pixel search on the mask.
  const faceTop = lm[ANCHORS.top].y, faceBot = lm[ANCHORS.chin].y, fh = Math.max(1, faceBot - faceTop);
  const yTop = Math.max(0, faceTop - fh * 0.04), yBot = Math.min(H, faceBot + fh * 0.03);
  const guess = (lm[ANCHORS.glabella].x + lm[ANCHORS.nose].x + lm[ANCHORS.philtrum].x) / 3;
  let x = guess, fit = null;
  if (a.maskUsable) {
    fit = searchMidline(mask, W, H, guess, yTop, yBot, { range: 15, step: 0.5 });
    x = fit.x;
  }
  const mid = { A: { x, y: yTop }, B: { x, y: yBot } };

  // crop box for the three result panels (all landmarks + margin)
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const padX = (x1 - x0) * 0.22, padY = (y1 - y0) * 0.18;
  x0 = Math.max(0, x0 - padX); x1 = Math.min(W, x1 + padX); y0 = Math.max(0, y0 - padY); y1 = Math.min(H, y1 + padY);

  return {
    pins, mid, mask,
    guessX: guess, fit,
    compDefault: a.pose.level === 'compensate' && !!unrot,
    compAvailable: !!unrot,
    crop: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
  };
}
