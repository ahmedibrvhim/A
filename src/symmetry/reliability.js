// Reliability for automatic AND hand-edited state. No model inference: reuses the photo and model outputs.
import { compareContours, regionConfidence, sharpness } from './contour.js';
import { assessQuality, lightingBalance } from './quality.js';
import { expressionCues, robustMidline } from './reference.js';
import { REGIONS } from './math.js';

const inMask = (lm, mask, W, H, S) => {
  const ids = [1, 168, 6, 164, 33, 263, 61, 291, 234, 454, 152], r = Math.max(2, Math.round(0.05 * S));
  return ids.filter((i) => { for (let y = -r; y <= r; y += 2) for (let x = -r; x <= r; x += 2) { const px = Math.round(lm[i].x) + x, py = Math.round(lm[i].y) + y; if (px >= 0 && py >= 0 && px < W && py < H && mask[py * W + px]) return true; } return false; }).length / ids.length;
};

export function buildReliability(a, { lm, mid, autoMid = mid, mask, valid, maskEdited = false, axisFor, manual = false }) {
  const W = a.width, H = a.height, S = Math.hypot(lm[33].x - lm[263].x, lm[33].y - lm[263].y) || 1;
  let count = 0, prob = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { count++; if (maskEdited && a.faceProb) prob += a.faceProb[i]; }
  const usable = maskEdited ? count > W * H * 0.01 : a.maskUsable;
  // a hand-moved midline that disagrees with the fit raises uncertainty, never lowers it
  const moved = Math.max(Math.abs(mid.A.x - autoMid.A.x), Math.abs(mid.B.x - autoMid.B.x)) / S;
  const fit = robustMidline(lm, mid.A.y, mid.B.y);
  const expression = expressionCues(lm, a.blend);
  const lighting = usable ? lightingBalance(a.canvas, mask, mid.A, mid.B) : { unevenness: null, brighter: null };
  const quality = assessQuality({
    axisUncertainty: Math.max(fit ? fit.uncertainty : 1, moved), expression, sharp: sharpness(a.canvas, a.lm),
    pose: a.pose, poseReliable: a.poseReliable, rollCheck: a.rollCheck, ipdOrig: a.ipdOrig, drift: a.drift, lighting,
    maskUsable: usable, maskConfidence: maskEdited && a.faceProb ? prob / Math.max(1, count) : a.maskConfidence,
    landmarksInMask: maskEdited || manual ? inMask(lm, mask, W, H, S) : a.landmarksInMask,
  });
  const contour = usable ? compareContours(mask, valid, W, H, mid, (lm[33].y + lm[263].y) / 2, lm[152].y, S, axisFor) : null;
  const unc = Object.fromEntries(REGIONS.map((r) => { const x = axisFor(r); return [r, x ? Math.max(x.uncertainty, moved) : null]; }));
  quality.regions = regionConfidence(quality.factors, expression.flags, contour, unc);
  quality.regions.forEach((r) => { r.uncertainty = unc[r.id]; });
  quality.manual = manual;
  return { quality, lighting, contour };
}
