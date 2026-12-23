/*
  One-shot scoring for the scanner page (no editor, no manual edits). Everything is measured on the ANATOMICAL midline only:
  the optimised "mask midline" of the editor slides towards whatever makes the outline look most symmetric, which flatters
  lopsided faces, so it is not used for the headline number.

  (fallback formula, used only when anatomical parsing is unavailable)
  total = 0.75 * pinScore + 0.25 * maskPoints(IoU)      pinScore = 100 * exp(-k * mean pair error / IPD)      (k = PIN_K)
  regions: one 0..100 score per facial feature from the same pair errors.
*/
import {
  FACE_AXIS_IDS, MOUTH_PIXEL_WEIGHT, NOSE_PIXEL_WEIGHT, REGIONS, combine, fitAnatomicalMidline, maskSymmetry, scoreEyes, scoreMouth, scoreMouthPixels, scoreNose, scoreNosePixels, scorePins,
} from './math.js';
import { combineFeatures, poseFactorOf } from './parsing/index.js';

// luminance of the (roll-corrected) working canvas; null when the pixels can't be read
function grayOf(canvas, W, H) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const d = canvas.getContext('2d').getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

// How much of the nose change reaches the headline number. The old total only counted the nose through one wing pair
// (about 1/13 of the pin average), so the better nose score is added on top: total += NOSE_TOTAL_WEIGHT * (new nose - old nose).
export const NOSE_TOTAL_WEIGHT = 0.2;
export const MOUTH_TOTAL_WEIGHT = 0.15;
export const EYES_TOTAL_WEIGHT = 0.15;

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
  // nose + mouth: (1) landmarks against a face axis that does not pass through them (bridge / tip / septum / lip centre can't hide), and
  // (2) the real pixels, left half vs mirrored right half, because the face mesh smooths a crooked nose or mouth towards a symmetric one.
  const oldRegion = { nose: regions.nose, mouth: regions.mouth, eyes: regions.eyes };
  let nosePix = null, mouthPix = null, total = res.total;
  const on = (reg) => pins.find((p) => p.region === reg && p.enabled !== false);
  if (a.lm && (on('nose') || on('mouth') || on('eyes'))) {
    const pts = s.compDefault && a.unrot ? a.unrot : a.lm;
    let gray = null, axis = null;
    try {
      gray = grayOf(a.canvas, a.width, a.height);       // pixels live in the real photo: axis from the real landmarks, not the 3D-corrected copy
      axis = fitAnatomicalMidline(a.lm, s.mid.A.y, s.mid.B.y, FACE_AXIS_IDS);
    } catch (e) { gray = null; }
    if (on('nose')) {
      regions.nose = scoreNose(pts, s.mid.A.y, s.mid.B.y, pinRes.S, res.k).score;
      try { if (gray) nosePix = scoreNosePixels(gray, a.width, a.height, axis, a.lm, a.ipd); } catch (e) { nosePix = null; }
      if (nosePix) regions.nose = (1 - NOSE_PIXEL_WEIGHT) * regions.nose + NOSE_PIXEL_WEIGHT * nosePix.score;
    }
    if (on('eyes')) { try { regions.eyes = scoreEyes(pts, s.mid.A.y, s.mid.B.y, pinRes.S, res.k).score; } catch (e) { /* lid points missing: keep the corner-only score */ } }
    if (on('mouth')) {
      regions.mouth = scoreMouth(pts, s.mid.A.y, s.mid.B.y, pinRes.S, res.k).score;
      try { if (gray) mouthPix = scoreMouthPixels(gray, a.width, a.height, axis, a.lm, a.ipd); } catch (e) { mouthPix = null; }
      if (mouthPix) regions.mouth = (1 - MOUTH_PIXEL_WEIGHT) * regions.mouth + MOUTH_PIXEL_WEIGHT * mouthPix.score;
    }
  }
  // the old total saw the nose / mouth through one pair each and the eyes through their corners only, so the better scores are added on top of it
  for (const [reg, w] of [['nose', NOSE_TOTAL_WEIGHT], ['mouth', MOUTH_TOTAL_WEIGHT], ['eyes', EYES_TOTAL_WEIGHT]]) {
    if (total != null && oldRegion[reg] != null && regions[reg] != null) total += w * (regions[reg] - oldRegion[reg]);
  }
  if (total != null) total = Math.max(0, Math.min(100, total));
  // With anatomical parsing the headline number comes from the feature scores (documented weights in parsing/scoring.js);
  // the face-skin silhouette no longer contributes to it. Without parsing the previous pin + mask formula above is kept.
  let detail = null, reliability = null, reliabilityTier = null;
  if (s.features) {
    const c = combineFeatures(regions, s.features, poseFactorOf(a));
    if (c.total != null) { total = c.total; Object.assign(regions, c.regions); detail = c.detail; reliability = c.reliability; reliabilityTier = c.reliabilityTier; }
  }
  return { detail, reliability, reliabilityTier, total, regions, nosePix, mouthPix, iou, coverage, meanErr: res.meanErr, k: res.k, basis: res.basis, per: res.per };
}
