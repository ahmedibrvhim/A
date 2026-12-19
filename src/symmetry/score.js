/*
  One-shot scoring for the scanner page (no editor, no manual edits). Everything is measured on the ANATOMICAL midline only:
  the optimised "mask midline" of the editor slides towards whatever makes the outline look most symmetric, which flatters
  lopsided faces, so it is not used for the headline number.

  total = 0.75 * pinScore + 0.25 * maskPoints(IoU)      pinScore = 100 * exp(-k * mean pair error / IPD)      (k = PIN_K)
  regions: one 0..100 score per facial feature from the same pair errors.
*/
import { REGIONS, combine, maskSymmetry, scoreNose, scorePins } from './math.js';

export function scoreFace(a, s) {
  const pins = s.pins.map((p) => ({ ...p }));
  const pinRes = scorePins(pins, s.mid.A, s.mid.B, s.compDefault);
  let iou = null, coverage = null;
  if (a.maskUsable) {
    const mi = maskSymmetry(a.confidenceFilteredMask, a.validity, a.width, a.height, s.mid.A, s.mid.B, { stride: 1 });
    iou = mi.iou; coverage = mi.union > 0 ? mi.used / Math.max(1, mi.used + mi.skipped) : null;
  }
  const res = combine(pinRes, iou);
  const regions = {};
  for (const r of REGIONS) if (res.regions[r] != null) regions[r] = res.regions[r];
  // nose: scored against a face axis that does not pass through the nose, plus bridge/tip deviation (a crooked nose can't hide)
  const noseOn = pins.find((p) => p.region === 'nose' && p.enabled !== false);
  if (noseOn && a.lm) {
    const pts = s.compDefault && a.unrot ? a.unrot : a.lm;
    const nose = scoreNose(pts, s.mid.A.y, s.mid.B.y, pinRes.S, res.k);
    regions.nose = nose.score;
  }
  return { total: res.total, regions, iou, coverage, meanErr: res.meanErr, k: res.k, basis: res.basis, per: res.per };
}
