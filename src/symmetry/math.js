/*
  Symmetry maths: pure functions, no DOM, no MediaPipe. Everything here is unit-tested by scripts/symmetry-test.mjs.

  Coordinate conventions
  - "image space": x right, y DOWN, pixels of the roll-corrected working image.
  - MediaPipe's facial transformation matrix lives in "camera space": x right, y UP, z towards the viewer.
    Converting an image-space delta (dx, dy, dz) to camera space is therefore (dx, -dy, -dz).
  - Pin pairs are always ordered [image-left, image-right]  (e.g. 33 = outer corner of the eye that appears on the LEFT of the photo).
*/

export const DEG = 180 / Math.PI;

// ─────────────────────────── pin pairs / regions ───────────────────────────
export const REGIONS = ['contour', 'eyes', 'brows', 'nose', 'mouth'];

// Default MediaPipe 478-mesh symmetric pair map (from the spec). `l`/`r` are re-ordered by x at start-up, so a wrong
// left/right guess here can never flip the maths.
export const PAIRS = [
  { id: 'eye_inner',  region: 'eyes',    l: 133, r: 362 },
  { id: 'eye_outer',  region: 'eyes',    l: 33,  r: 263 },
  { id: 'pupil',      region: 'eyes',    l: 468, r: 473 },
  { id: 'brow_inner', region: 'brows',   l: 107, r: 336 },
  { id: 'brow_arch',  region: 'brows',   l: 105, r: 334 },
  { id: 'brow_tail',  region: 'brows',   l: 70,  r: 300 },
  { id: 'nose_ala',   region: 'nose',    l: 129, r: 358 },
  { id: 'lip_corner', region: 'mouth',   l: 61,  r: 291 },
  { id: 'cheekbone',  region: 'contour', l: 234, r: 454 },
  { id: 'gonion',     region: 'contour', l: 172, r: 397 },
];
// Midline anchors (not mirrored pairs): glabella, nose tip, chin. 164 = philtrum, 10 = top of forehead.
export const ANCHORS = { glabella: 168, nose: 1, philtrum: 164, chin: 152, top: 10 };

// ─────────────────────────── head pose ───────────────────────────

/*
  Euler angles from MediaPipe's 4x4 COLUMN-MAJOR matrix m, exactly as in the spec.
  NOTE on names: in MediaPipe's y-up camera space the matrix element m[2] belongs to the rotation about the VERTICAL axis
  (turning the head left/right) and m[6]/m[10] to the rotation about the HORIZONTAL axis (nodding). So the value the spec
  calls `pitch` is physically the head TURN and the value it calls `yaw` is the NOD. The names and formulas are kept as
  specified; poseFromAngles() below maps them to their physical meaning for the on-screen advice.
*/
export function eulerFromMatrix(m) {
  const sy = Math.hypot(m[0], m[1]);
  return {
    pitch: Math.atan2(-m[2], sy) * DEG,
    yaw: Math.atan2(m[6], m[10]) * DEG,
    roll: Math.atan2(m[1], m[0]) * DEG,
  };
}

// Pose gate. Thresholds from the spec: <=5 fine, 5..12 compensate in 3D, >12 warn (>=15 strong warn), nose/cheek ratio > 1.25 warn.
export const GATE = { ok: 5, compensate: 12, strong: 15, ratio: 1.25 };

/*
  angles: result of eulerFromMatrix   ratio: cheek-to-nose width ratio (>=1)
  Returns { level: 'ok' | 'compensate' | 'warn', severe, turn, nod, worst }.
  turn/nod are the PHYSICAL angles (see note above); `worst` is the spec's max(|yaw|,|pitch|).
*/
export function poseFromAngles(angles, ratio = 1) {
  const turn = angles.pitch;       // spec "pitch" formula = rotation about the vertical axis = head turn
  const nod = angles.yaw;          // spec "yaw" formula   = rotation about the horizontal axis = nod
  const worst = Math.max(Math.abs(angles.yaw), Math.abs(angles.pitch));
  let level = 'ok';
  if (worst > GATE.compensate || ratio > GATE.ratio) level = 'warn';
  else if (worst > GATE.ok) level = 'compensate';
  return { level, severe: worst >= GATE.strong || ratio > 1.4, turn, nod, worst, ratio };
}

// Which way is the face turned in the PHOTO? and how unbalanced are the two cheeks? (nose tip between cheekbones 234 / 454)
export function cheekNoseRatio(lm) {
  const a = lm[234], b = lm[454], n = lm[1];
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
  const dl = Math.max(1e-6, n.x - left), dr = Math.max(1e-6, right - n.x);
  return { ratio: Math.max(dl, dr) / Math.min(dl, dr), towards: dl < dr ? 'left' : 'right' };
}

/*
  3D landmark un-rotation (spec): centre every landmark on the nose-bridge origin O (landmark 168), multiply by R^T and
  add O back. Only x' and y' are needed for 2D scoring.
    x' = m[0]*dx + m[1]*dy + m[2]*dz + O.x
    y' = m[4]*dx + m[5]*dy + m[6]*dz + O.y
  These are the spec's formulas in camera axes; because image space is y-down / z-away we convert the delta to camera
  axes first (dx, -dy, -dz) and convert the result back (x, -y). The rotation columns are normalised first so that a scale
  baked into the matrix cannot stretch the face.
  lm: [{x,y,z}] in pixels (z in the same scale as x). Returns [{x,y}].
*/
export function unrotateLandmarks(lm, m, originIndex = 168) {
  const col = (o) => {
    const n = Math.hypot(m[o], m[o + 1], m[o + 2]) || 1;
    return [m[o] / n, m[o + 1] / n, m[o + 2] / n];
  };
  const c0 = col(0), c1 = col(4);
  const O = lm[originIndex];
  return lm.map((p) => {
    const dx = p.x - O.x, dy = -(p.y - O.y), dz = -((p.z || 0) - (O.z || 0));
    const xc = c0[0] * dx + c0[1] * dy + c0[2] * dz;
    const yc = c1[0] * dx + c1[1] * dy + c1[2] * dz;
    return { x: O.x + xc, y: O.y - yc };
  });
}

// ─────────────────────────── geometry ───────────────────────────

// Reflection of P across the line through A -> B (spec formula).
export function reflectPoint(P, A, B) {
  const vx = B.x - A.x, vy = B.y - A.y;
  const L2 = vx * vx + vy * vy || 1;
  const t = ((P.x - A.x) * vx + (P.y - A.y) * vy) / L2;
  const px = A.x + t * vx, py = A.y + t * vy;
  return { x: 2 * px - P.x, y: 2 * py - P.y };
}

// ─────────────────────────── pin score ───────────────────────────

export const PIN_K = 3.5;
export const pinScoreFromError = (meanNormErr) => 100 * Math.exp(-PIN_K * meanNormErr);

/*
  pins: [{ id, region, l:{x,y}, r:{x,y}, dl?:{x,y}, dr?:{x,y} }]   dl/dr = pose-compensation offsets (see session.js)
  Each pin's error d_i = | reflect(P_left) - P_right |, divided by the inter-ocular distance S.
*/
export function scorePins(pins, A, B, useComp = false) {
  const eff = (p, d) => (useComp && d ? { x: p.x + d.x, y: p.y + d.y } : p);
  const per = pins.map((p) => {
    const l = eff(p.l, p.dl), r = eff(p.r, p.dr);
    const refl = reflectPoint(l, A, B);
    return { id: p.id, region: p.region, l, r, refl, d: Math.hypot(refl.x - r.x, refl.y - r.y) };
  });
  const eye = per.find((q) => q.id === 'pupil') || per.find((q) => q.id === 'eye_outer');
  const S = Math.max(1, eye ? Math.hypot(eye.l.x - eye.r.x, eye.l.y - eye.r.y) : 1);
  per.forEach((q) => { q.e = q.d / S; });
  const mean = (arr) => (arr.length ? arr.reduce((s, q) => s + q.e, 0) / arr.length : 0);
  const regions = {};
  for (const reg of REGIONS) {
    const list = per.filter((q) => q.region === reg);
    if (list.length) regions[reg] = pinScoreFromError(mean(list));
  }
  return { score: pinScoreFromError(mean(per)), meanErr: mean(per), S, per, regions };
}

// ─────────────────────────── mask score ───────────────────────────

export function maskBBox(mask, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (mask[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/*
  Mask contour IoU (spec): split the mask along the midline A->B into M_left and M_right, mirror M_right across the midline
  and return |M_left ∩ M'_right| / |M_left ∪ M'_right|  (0..1).
  Implemented by INVERSE mapping (for every pixel on the left side, look up the mask at its mirror position), so the
  mirrored half never has holes, whatever the tilt of the midline.
*/
export function maskIoU(mask, W, H, A, B, bbox) {
  bbox = bbox || maskBBox(mask, W, H);
  if (!bbox) return 0;
  let a = A, b = B;
  if (b.y < a.y) { a = B; b = A; }                 // always oriented top -> bottom, so "left" = image-left
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  if (len < 1e-6 || Math.abs(dy) < 1e-6) return 0;
  const nx = -dy / len, ny = dx / len;              // unit normal; s = n·(p-a) > 0 on the image-left side
  const slope = dx / dy;

  // area worth scanning: the mask bbox plus its mirror image
  const refl = (px, py) => { const s = nx * (px - a.x) + ny * (py - a.y); return [px - 2 * s * nx, py - 2 * s * ny]; };
  const cs = [[bbox.x0, bbox.y0], [bbox.x1 + 1, bbox.y0], [bbox.x0, bbox.y1 + 1], [bbox.x1 + 1, bbox.y1 + 1]];
  let xs0 = bbox.x0, xs1 = bbox.x1 + 1, ys0 = bbox.y0, ys1 = bbox.y1 + 1;
  for (const [cx, cy] of cs) {
    const [rx, ry] = refl(cx, cy);
    xs0 = Math.min(xs0, rx); xs1 = Math.max(xs1, rx); ys0 = Math.min(ys0, ry); ys1 = Math.max(ys1, ry);
  }
  xs0 = Math.max(0, Math.floor(xs0)); ys0 = Math.max(0, Math.floor(ys0));
  xs1 = Math.min(W, Math.ceil(xs1)); ys1 = Math.min(H, Math.ceil(ys1));

  let inter = 0, uni = 0;
  for (let y = ys0; y < ys1; y++) {
    const py = y + 0.5;
    const xl = a.x + (py - a.y) * slope;            // where the midline crosses this row
    const xEnd = Math.min(xs1 - 1, Math.ceil(xl - 0.5) - 1);
    for (let x = xs0; x <= xEnd; x++) {
      const px = x + 0.5;
      const s = nx * (px - a.x) + ny * (py - a.y);
      const ix = Math.floor(px - 2 * s * nx), iy = Math.floor(py - 2 * s * ny);
      const m1 = mask[y * W + x];
      const m2 = ix >= 0 && ix < W && iy >= 0 && iy < H ? mask[iy * W + ix] : 0;
      if (m1 & m2) inter++;
      if (m1 | m2) uni++;
    }
  }
  return uni ? inter / uni : 0;
}

/*
  Midline optimisation (spec): start at x0, try every x in x0 ± range in `step` px steps (±15 px, 0.5 px by default) with a
  vertical line, keep the x that maximises the IoU between the left half of the mask and the mirrored right half.
  Ties go to the candidate closest to x0.
*/
export function searchMidline(mask, W, H, x0, yTop, yBot, { range = 15, step = 0.5 } = {}) {
  const bbox = maskBBox(mask, W, H);
  if (!bbox) return { x: x0, iou: 0, start: 0, found: false };
  const at = (x) => maskIoU(mask, W, H, { x, y: yTop }, { x, y: yBot }, bbox);
  const start = at(x0);
  let best = x0, bestIoU = start;
  for (let k = -Math.round(range / step); k <= Math.round(range / step); k++) {
    const x = x0 + k * step;
    const v = at(x);
    if (v > bestIoU + 1e-12 || (Math.abs(v - bestIoU) <= 1e-12 && Math.abs(x - x0) < Math.abs(best - x0))) { best = x; bestIoU = v; }
  }
  return { x: best, iou: bestIoU, start, found: true };
}

// ─────────────────────────── total ───────────────────────────

export const WEIGHTS = { mask: 0.6, pins: 0.4 };

/*
  maskIoUValue: 0..1 or null (no usable mask).  Returns every number the UI shows.
  Total = 0.60 * Score_mask + 0.40 * Score_pins   (pins only, when there is no mask)
  The "contour" region mixes the mask score with the cheek/jaw pins using the same 60/40 weights.
*/
export function combine(pinRes, maskIoUValue) {
  const maskScore = maskIoUValue == null ? null : maskIoUValue * 100;
  const total = maskScore == null ? pinRes.score : WEIGHTS.mask * maskScore + WEIGHTS.pins * pinRes.score;
  const regions = { ...pinRes.regions };
  if (maskScore != null && regions.contour != null) regions.contour = WEIGHTS.mask * maskScore + WEIGHTS.pins * regions.contour;
  else if (maskScore != null) regions.contour = maskScore;
  return { total, maskScore, pinsScore: pinRes.score, regions, meanErr: pinRes.meanErr, S: pinRes.S, per: pinRes.per };
}

// 0..4 verdict tier used for the skull's words and mood.
export function tierOf(score) {
  if (score >= 90) return 0;
  if (score >= 80) return 1;
  if (score >= 70) return 2;
  if (score >= 55) return 3;
  return 4;
}
