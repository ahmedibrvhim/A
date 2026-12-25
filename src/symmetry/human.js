/*
  "Is this a real human face?" gate, run during the scan. It is a set of independent checks, not a single model call:
    1  exactly one face              (two or more faces -> MULTI)
    2  the face is big enough        (face width >= 12% of the short side)
    3-7 anatomical proportions       face height/width, eye span, mouth width, nose width, eye->mouth distance (all as ratios of face width/height,
                                     measured on the 3D-aware landmark mesh) - cartoons, masks, animals and most dolls break several of them
    8  skin evidence                 the segmenter finds face-skin under the landmarks (only when a mask exists)
  The photo passes when no more than ONE proportion check fails and the skin check (if available) passes.
  This rejects non-faces and illustrations reliably; a hyper-realistic doll, mannequin or AI portrait can still pass, because it is a
  geometry test, not a liveness test. The page says "human face verified" only in that sense.
*/
const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const RANGES = {
  hw:    [0.95, 1.80],   // face height / width
  eyes:  [0.50, 0.85],   // outer eye corners span / face width
  mouth: [0.24, 0.62],   // mouth width / face width
  nose:  [0.15, 0.42],   // nose wing width / face width
  em:    [0.20, 0.52],   // eye line -> mouth line / face height
};
export const MIN_FACE_FRAC = 0.12;

export function humanCheck(lm, W, H, { faces = 1, landmarksInMask = null, maskUsable = false } = {}) {
  const fw = d(lm[234], lm[454]), fh = d(lm[10], lm[152]);
  const eyeY = (lm[33].y + lm[263].y) / 2, mouthY = (lm[61].y + lm[291].y) / 2;
  const v = {
    hw: fh / Math.max(1e-6, fw), eyes: d(lm[33], lm[263]) / Math.max(1e-6, fw), mouth: d(lm[61], lm[291]) / Math.max(1e-6, fw),
    nose: d(lm[129], lm[358]) / Math.max(1e-6, fw), em: Math.abs(mouthY - eyeY) / Math.max(1e-6, fh),
  };
  const checks = Object.keys(RANGES).map((id) => ({ id, value: v[id], ok: v[id] >= RANGES[id][0] && v[id] <= RANGES[id][1] }));
  const size = fw / Math.min(W, H);
  const sizeOk = size >= MIN_FACE_FRAC;
  const proportionFails = checks.filter((c) => !c.ok).length;
  const skinOk = !maskUsable || landmarksInMask == null || landmarksInMask >= 0.4;
  const human = faces === 1 && sizeOk && proportionFails <= 1 && skinOk;
  let reason = null;
  if (faces > 1) reason = 'MULTI'; else if (!human) reason = sizeOk ? 'NOT_HUMAN' : 'SMALL';
  return { human, reason, faces, size, sizeOk, skinOk, checks, proportionFails, confidence: Math.max(0, 1 - proportionFails / 3) * (skinOk ? 1 : 0.5) };
}
