/*
  Turns a pipeline result into the editable session the canvas works on. Runs once per photo; the editor never calls MediaPipe.

  Mask state (3 pipeline buffers + the editor's own):
    rawAutoMask             untouched model output                                   (kept for reference / "what did the model say")
    confidenceFilteredMask  thresholded face-skin mask = the starting point of edits  (also the baseline used to show manual edits)
    validity                0 = uncertain pixel, excluded from IoU unless the person paints over it
    userEditedMask          created by the editor from confidenceFilteredMask; brush / eraser strokes live here and survive pin drags,
                            midline moves and every recalculation (Undo / Redo history).

  Two midlines:
    anatomical  least-squares line through glabella, nose bridge, nose tip, philtrum, chin   (primary; used for pin reflection)
    mask        the anatomical line shifted sideways by dx, |dx| <= 0.10 * IPD, chosen by a regularised subpixel IoU search
*/
import { ANCHORS, PAIRS, REGIONS, fitAnatomicalMidline, searchMaskMidline } from './math.js';
import { assessQuality, lightingBalance } from './quality.js';
import { measure } from './parsing/index.js';

export const MASK_CLAMP_FRAC = 0.1;

export function createSession(a) {
  const { width: W, height: H, lm, unrot } = a;
  const ipd = a.ipd;

  // ── pins: left/right decided from the real x positions, so a wrong order in PAIRS can never flip the maths ──
  const issues = [];
  const pins = PAIRS.map((p) => {
    let li = p.l, ri = p.r;
    if (lm[li].x > lm[ri].x) { [li, ri] = [ri, li]; issues.push({ id: p.id, kind: 'swapped' }); }
    const l = { x: lm[li].x, y: lm[li].y }, r = { x: lm[ri].x, y: lm[ri].y };
    // pair validation on the roll-corrected photo: a mirror pair must sit at (almost) the same height
    if (Math.abs(l.y - r.y) > 0.25 * ipd) issues.push({ id: p.id, kind: 'height' });
    const off = (i) => (unrot ? { x: unrot[i].x - lm[i].x, y: unrot[i].y - lm[i].y } : { x: 0, y: 0 });
    return { id: p.id, region: p.region, optional: !!p.optional, enabled: !p.optional, l, r, dl: off(li), dr: off(ri) };
  });

  // ── anatomical midline ──
  const faceTop = lm[ANCHORS.top].y, faceBot = lm[ANCHORS.chin].y, fh = Math.max(1, faceBot - faceTop);
  const yTop = Math.max(0, faceTop - fh * 0.04), yBot = Math.min(H, faceBot + fh * 0.03);
  const mid = fitAnatomicalMidline(lm, yTop, yBot);

  // ── mask midline (constrained, regularised) ──
  const filtered = a.confidenceFilteredMask;
  const fit = a.maskUsable ? searchMaskMidline(filtered, a.validity, W, H, mid, ipd, { clampFrac: MASK_CLAMP_FRAC, lambda: 0.03 }) : { dx: 0, found: false, limit: MASK_CLAMP_FRAC * ipd };

  // ── quality gate (separate from the score) ──
  const lighting = a.maskUsable ? lightingBalance(a.canvas, filtered, mid.A, mid.B) : { unevenness: null, brighter: null };
  const quality = assessQuality({
    pose: a.pose, poseReliable: a.poseReliable, rollCheck: a.rollCheck, ipdOrig: a.ipdOrig, maskUsable: a.maskUsable, maskConfidence: a.maskConfidence,
    landmarksInMask: a.landmarksInMask, lighting, drift: a.drift,
  });

  // ── crop box for the result panels ──
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const padX = (x1 - x0) * 0.22, padY = (y1 - y0) * 0.18;
  x0 = Math.max(0, x0 - padX); x1 = Math.min(W, x1 + padX); y0 = Math.max(0, y0 - padY); y1 = Math.min(H, y1 + padY);

  // feature-level measurements from the anatomical parts (only when the parser ran)
  let features = null;
  if (a.parse && a.maskUsable) { try { features = measure(a, a.parse.labels, lighting); } catch (e) { console.warn('[symmetry] feature analysis failed:', e); } }

  return {
    features, pins, mid, maskDx: fit.dx, maskFit: fit, ipd, issues, quality, lighting, regions: REGIONS,
    buffers: { raw: a.rawAutoMask, filtered, validity: a.validity },
    anchors: [ANCHORS.glabella, ANCHORS.bridge, ANCHORS.nose, ANCHORS.philtrum, ANCHORS.chin].map((i) => ({ x: lm[i].x, y: lm[i].y })),
    compAvailable: !!unrot, compDefault: !!unrot && a.pose.level === 'compensate',
    crop: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
  };
}
