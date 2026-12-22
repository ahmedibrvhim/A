/*
  One-shot scoring for the scanner page (no editor, no manual edits). Everything is measured on the ANATOMICAL midline only:
  the optimised "mask midline" of the editor slides towards whatever makes the outline look most symmetric, which flatters
  lopsided faces, so it is not used for the headline number.

  total = 0.75 * pinScore + 0.25 * maskPoints(IoU)      pinScore = 100 * exp(-k * mean error over enabled pins)
  regions: one 0..100 score per facial feature from the same pair errors.
*/
import {
  MOUTH_PIXEL_WEIGHT, NOSE_PIXEL_WEIGHT, PAIRS, PIN_K, REGIONS, combine, maskSymmetry, pinScoreFromError, scoreEyes, scoreMouth, scoreMouthPixels, scoreNose, scoreNosePixels, scorePins,
} from './math.js';
import { robustMidline } from './reference.js';

// luminance of the (roll-corrected) working canvas; null when the pixels can't be read
const grayCache = new WeakMap();
function grayOf(canvas, W, H) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const d = canvas.getContext('2d').getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

// landmark mesh with the (possibly hand-corrected) pin positions written back into it
function withPins(base, lm, pins, comp) {
  const out = base.slice();
  for (const p of pins) {
    const def = PAIRS.find((q) => q.id === p.id);
    if (!def) continue;
    const [li, ri] = lm[def.l].x > lm[def.r].x ? [def.r, def.l] : [def.l, def.r];
    for (const [i, q, d] of [[li, p.l, p.dl], [ri, p.r, p.dr]]) out[i] = { ...out[i], x: q.x + (comp && d ? d.x : 0), y: q.y + (comp && d ? d.y : 0) };
  }
  return out;
}

// One axis per region, plus whatever sideways shift / tilt the user applied to the shared midline by hand.
export function regionalAxes(points, autoMid, mid) {
  const cache = {};
  return (region) => {
    if (!(region in cache)) {
      const x = robustMidline(points, autoMid.A.y, autoMid.B.y, region);
      cache[region] = x && { ...x, A: { x: x.A.x + mid.A.x - autoMid.A.x, y: x.A.y }, B: { x: x.B.x + mid.B.x - autoMid.B.x, y: x.B.y } };
    }
    return cache[region];
  };
}

// The ONLY scoring path: scanner calls scoreFace(a, s); the editor passes its current state in `edit`.
export function scoreFace(a, s, edit = {}) {
  const pins = (edit.pins || s.pins).map((p) => ({ ...p }));
  const comp = edit.comp ?? s.compDefault, k = edit.k ?? PIN_K, mid = edit.mid || s.mid;
  const lm = a.lm ? withPins(a.lm, a.lm, pins, false) : null;
  const pts = lm && comp && a.unrot ? withPins(a.unrot, a.lm, pins, true) : lm;
  const axisFor = pts ? regionalAxes(pts, s.mid, mid) : () => null;
  const pinRes = scorePins(pins, mid.A, mid.B, comp, k, axisFor);
  let iou = edit.iou !== undefined ? edit.iou : null;
  let coverage = null;
  if (edit.iou === undefined && a.maskUsable) {
    const mi = maskSymmetry(a.confidenceFilteredMask, a.validity, a.width, a.height, mid.A, mid.B, { stride: 1 });
    iou = mi.iou; coverage = mi.union > 0 ? mi.used / Math.max(1, mi.used + mi.skipped) : null;
  }
  const res = combine(pinRes, iou);
  const regions = {};
  for (const r of REGIONS) if (res.regions[r] != null) regions[r] = res.regions[r];
  // nose + mouth: (1) landmarks against a face axis that does not pass through them (bridge / tip / septum / lip centre can't hide), and
  // (2) the real pixels, left half vs mirrored right half, because the face mesh smooths a crooked nose or mouth towards a symmetric one.
  let nosePix = null, mouthPix = null, total;
  const on = (reg) => pins.find((p) => p.region === reg && p.enabled !== false);
  if (a.lm && (on('nose') || on('mouth') || on('eyes'))) {
    let gray = null;
    try {
      gray = grayCache.get(a.canvas) || grayOf(a.canvas, a.width, a.height); if (gray) grayCache.set(a.canvas, gray);       // pixels live in the real photo: axis from the real landmarks, not the 3D-corrected copy
    } catch (e) { gray = null; }
    const pixelAxis = regionalAxes(lm, s.mid, mid);      // pixels live in the real photo, not the 3D-corrected copy
    const put = (reg, v) => { if (v == null) delete regions[reg]; else regions[reg] = v; };      // no independent axis: report nothing
    if (on('nose')) {
      put('nose', scoreNose(pts, mid.A.y, mid.B.y, pinRes.S, res.k, axisFor('nose')).score);
      try { const axis = pixelAxis('nose'); if (gray && axis && regions.nose != null) nosePix = scoreNosePixels(gray, a.width, a.height, axis, lm, a.ipd); } catch (e) { nosePix = null; }
      if (nosePix) regions.nose = (1 - NOSE_PIXEL_WEIGHT) * regions.nose + NOSE_PIXEL_WEIGHT * nosePix.score;
    }
    if (on('eyes')) { try { put('eyes', scoreEyes(pts, mid.A.y, mid.B.y, pinRes.S, res.k, axisFor('eyes'), new Set(pins.filter((p) => p.enabled === false).flatMap((p) => { const d = PAIRS.find((q) => q.id === p.id); return d ? [d.l, d.r] : []; }))).score); } catch (e) { /* lid points missing: keep the corner-only score */ } }
    if (on('mouth')) {
      put('mouth', scoreMouth(pts, mid.A.y, mid.B.y, pinRes.S, res.k, axisFor('mouth')).score);
      try { const axis = pixelAxis('mouth'); if (gray && axis && regions.mouth != null) mouthPix = scoreMouthPixels(gray, a.width, a.height, axis, lm, a.ipd); } catch (e) { mouthPix = null; }
      if (mouthPix) regions.mouth = (1 - MOUTH_PIXEL_WEIGHT) * regions.mouth + MOUTH_PIXEL_WEIGHT * mouthPix.score;
    }
  }
  // Headline = the same formula as before (mask + exp(-k * mean pin error)), but a region with a dedicated scorer contributes the
  // error equivalent of its DISPLAYED score, once, through its own pins. Replaces the old add-on, which counted those pins twice.
  const used = pinRes.per.filter((q) => q.enabled && regions[q.region] != null);
  const errOf = (q) => (['eyes', 'nose', 'mouth'].includes(q.region) ? -Math.log(Math.max(1, regions[q.region]) / 100) / res.k : q.e);
  const meanErr = used.length ? used.reduce((t, q) => t + errOf(q), 0) / used.length : null;
  const head = combine({ ...pinRes, meanErr, score: meanErr == null ? null : pinScoreFromError(meanErr, res.k) }, iou);
  total = head.total;
  const omitted = REGIONS.filter((r) => pins.some((p) => p.region === r && p.enabled !== false) && regions[r] == null);
  return { ...res, pinsScore: head.pinsScore, basis: head.basis, omitted, axisFor, lm, total, regions, nosePix, mouthPix, iou, coverage, meanErr, k: res.k, per: res.per };
}
