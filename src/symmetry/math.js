/*
  Symmetry maths v2: pure functions, no DOM, no MediaPipe. Covered by src/symmetry/math-geometry.test.js.

  Coordinate conventions
  - "image space": x right, y DOWN, pixels of the roll-corrected working image.
  - MediaPipe's facial transformation matrix lives in "camera space": x right, y UP, z towards the viewer.
    An image-space delta (dx, dy, dz) becomes (dx, -dy, -dz) in camera space.
  - Matrix layout: facialTransformationMatrixes[i].data is a 4x4 matrix in COLUMN-MAJOR order, so element r_ij (row i, column j)
    is m[j*4 + i]. Column 0 = m[0..2], column 1 = m[4..6], column 2 = m[8..10], translation = m[12..14].
  - Pin pairs are ordered [image-left, image-right].
*/

import { robustMidline } from './reference.js';

export const DEG = 180 / Math.PI;

// ───────────────────────── pin pairs / regions ─────────────────────────
export const REGIONS = ['eyes', 'brows', 'nose', 'mouth', 'cheeks', 'jaw', 'chin'];

/*
  Mirror pairs of the 478-point mesh. Pairs 1-10 come from the spec; cheeks/jaw/chin pairs are the mirrored points of the face oval
  (…454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234…).
  optional: true  -> iris centres. Gaze direction moves them without any facial asymmetry, so they start EXCLUDED (the person can include them).
*/
export const PAIRS = [
  { id: 'eye_inner',  region: 'eyes',   l: 133, r: 362 },
  { id: 'eye_outer',  region: 'eyes',   l: 33,  r: 263 },
  { id: 'pupil',      region: 'eyes',   l: 468, r: 473, optional: true },
  { id: 'brow_inner', region: 'brows',  l: 107, r: 336 },
  { id: 'brow_arch',  region: 'brows',  l: 105, r: 334 },
  { id: 'brow_tail',  region: 'brows',  l: 70,  r: 300 },
  { id: 'nose_ala',   region: 'nose',   l: 129, r: 358 },
  { id: 'lip_corner', region: 'mouth',  l: 61,  r: 291 },
  { id: 'cheekbone',  region: 'cheeks', l: 234, r: 454 },
  { id: 'cheek_low',  region: 'cheeks', l: 93,  r: 323 },
  { id: 'jaw_mid',    region: 'jaw',    l: 58,  r: 288 },
  { id: 'gonion',     region: 'jaw',    l: 172, r: 397 },
  { id: 'chin_side',  region: 'chin',   l: 149, r: 378 },
  { id: 'chin_low',   region: 'chin',   l: 176, r: 400 },
];
// Anatomical midline landmarks: glabella 168, nose bridge 6, nose tip 1, philtrum 164, chin 152. 10 = top of forehead.
export const ANCHORS = { glabella: 168, bridge: 6, nose: 1, philtrum: 164, chin: 152, top: 10 };
export const MIDLINE_IDS = [168, 6, 1, 164, 152];

// ───────────────────────── rotation matrix + Euler angles ─────────────────────────

/*
  3x3 rotation block of the 4x4 column-major matrix, with a health report.
  Returns { R: [[r00,r01,r02],[r10,..],[r20,..]] (columns normalised), scale:[sx,sy,sz], ortho, det, ok }.
  ok === false for a missing/NaN matrix, a reflection (det<0), or a block that is far from a rotation: callers must then
  disable every 3D correction instead of using it.
*/
export function rotationFromMatrix(m) {
  const bad = { R: null, scale: [1, 1, 1], ortho: Infinity, det: 0, ok: false };
  if (!m || m.length < 16 || m.some((v) => !Number.isFinite(v))) return bad;
  const cols = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
  const scale = cols.map((c) => Math.hypot(c[0], c[1], c[2]));
  if (scale.some((s) => s < 1e-9)) return bad;
  const u = cols.map((c, j) => c.map((v) => v / scale[j]));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const ortho = Math.max(Math.abs(dot(u[0], u[1])), Math.abs(dot(u[0], u[2])), Math.abs(dot(u[1], u[2])));
  const cross = [u[1][1] * u[2][2] - u[1][2] * u[2][1], u[1][2] * u[2][0] - u[1][0] * u[2][2], u[1][0] * u[2][1] - u[1][1] * u[2][0]];
  const det = dot(u[0], cross);
  const spread = (Math.max(...scale) - Math.min(...scale)) / Math.max(...scale);
  const R = [0, 1, 2].map((i) => [u[0][i], u[1][i], u[2][i]]);          // R[row][col]
  return { R, scale, ortho, det, ok: ortho < 0.05 && det > 0.9 && spread < 0.15 };
}

/*
  Euler angles, exactly the spec's formulas, for the documented decomposition  R = Rz(roll) · Ry(turn) · Rx(nod)  (camera axes):
    sy    = hypot(m[0], m[1]) = cos(turn)
    pitch = atan2(-m[2], sy)          (spec name; physically the head TURN about the vertical axis)
    yaw   = atan2(m[6], m[10])        (spec name; physically the NOD about the horizontal axis)
    roll  = atan2(m[1], m[0])
  Gimbal lock (sy ~ 0, head turned ±90°): roll and nod are not separable. Convention: roll := 0 and the nod takes the whole
  remaining rotation, yaw = atan2(-m[9], m[5]). `gimbal: true` is returned so callers can distrust the pose.
*/
export function eulerFromMatrix(m) {
  const sy = Math.hypot(m[0], m[1]);
  const pitch = Math.atan2(-m[2], sy) * DEG;
  if (sy > 1e-6) return { pitch, yaw: Math.atan2(m[6], m[10]) * DEG, roll: Math.atan2(m[1], m[0]) * DEG, gimbal: false };
  return { pitch, yaw: Math.atan2(-m[9], m[5]) * DEG, roll: 0, gimbal: true };
}

// Roll of the inter-ocular line, converted to the matrix convention (y-up, counter-clockwise positive) so the two are comparable.
export function rollFromEyes(lm, left = 33, right = 263) {
  let a = lm[left], b = lm[right];
  if (a.x > b.x) [a, b] = [b, a];
  return -Math.atan2(b.y - a.y, b.x - a.x) * DEG;
}
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/* Dual roll cross-check. Disagreement above `tol` degrees means one of the two readings is wrong: the pose is "unreliable". */
export function rollCrossCheck(matrixRoll, eyeRoll, tol = 5) {
  if (matrixRoll == null || eyeRoll == null || !Number.isFinite(matrixRoll) || !Number.isFinite(eyeRoll)) return { diff: null, agree: false, reason: 'missing' };
  const diff = Math.abs(wrap180(matrixRoll - eyeRoll));
  return { diff, agree: diff <= tol, reason: diff <= tol ? 'ok' : 'disagree' };
}

// Pose gate. Thresholds from the spec: <=5 fine, 5..12 compensate in 3D, >12 warn (>=15 strong), nose/cheek ratio > 1.25 warn.
export const GATE = { ok: 5, compensate: 12, strong: 15, ratio: 1.25 };

export function poseFromAngles(angles, ratio = 1) {
  const turn = angles.pitch, nod = angles.yaw;       // see eulerFromMatrix: spec "pitch" = turn, spec "yaw" = nod
  const worst = Math.max(Math.abs(angles.yaw), Math.abs(angles.pitch));
  let level = 'ok';
  const turned = Math.abs(turn) >= 3 ? ratio : 1;        // an off-centre nose alone is not head rotation
  if (worst > GATE.compensate || turned > GATE.ratio) level = 'warn';
  else if (worst > GATE.ok) level = 'compensate';
  return { level, severe: worst >= GATE.strong || turned > 1.4, turn, nod, worst, ratio };
}

export function cheekNoseRatio(lm) {
  const a = lm[234], b = lm[454], n = lm[1];
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
  const dl = Math.max(1e-6, n.x - left), dr = Math.max(1e-6, right - n.x);
  return { ratio: Math.max(dl, dr) / Math.min(dl, dr), towards: dl < dr ? 'left' : 'right' };
}

/*
  Full 3D un-rotation  P' = R^T (P - O) + O  on ONE consistent 3D point set.
  tasks-vision's FaceLandmarker does not return metric world landmarks, so the set used here is the landmark mesh expressed in
  pixel units on all three axes (x*W, y*H, z*W; MediaPipe gives z in the same scale as x). The rotation block is unit-less
  (columns normalised), so it can be applied to any isotropically scaled copy of the face. The 2D normalized landmarks used
  for drawing are never modified: callers keep the result separately, as offsets.
    x' = r00 dx + r10 dy + r20 dz + O.x  = m[0] dx + m[1] dy + m[2] dz + O.x
    y' = r01 dx + r11 dy + r21 dz + O.y  = m[4] dx + m[5] dy + m[6] dz + O.y
    z' = r02 dx + r12 dy + r22 dz + O.z  = m[8] dx + m[9] dy + m[10] dz + O.z
  evaluated in camera axes (dy, dz flipped), returned in image axes. Returns null when the matrix is not a trustworthy rotation.
*/
export function unrotate3D(pts, m, originIndex = 168) {
  const rot = rotationFromMatrix(m);
  if (!rot.ok) return null;
  const R = rot.R, O = pts[originIndex];
  return pts.map((p) => {
    const dx = p.x - O.x, dy = -(p.y - O.y), dz = -((p.z || 0) - (O.z || 0));
    const xc = R[0][0] * dx + R[1][0] * dy + R[2][0] * dz;
    const yc = R[0][1] * dx + R[1][1] * dy + R[2][1] * dz;
    const zc = R[0][2] * dx + R[1][2] * dy + R[2][2] * dz;
    return { x: O.x + xc, y: O.y - yc, z: (O.z || 0) - zc };
  });
}

// ───────────────────────── affine transform (image rotation) ─────────────────────────
/*
  ONE transform for everything. Rotating the image by `deg` (clockwise on screen) about its centre onto an enlarged canvas:
    x' = a x + c y + e,  y' = b x + d y + f      (canvas setTransform(a,b,c,d,e,f) uses exactly these numbers)
  The photo is drawn with this very matrix; landmarks / pins / masks mapped with fwd() and brought back with inv() use the same
  numbers, so nothing can drift.
*/
export function makeRotation(W, H, deg) {
  const r = deg / DEG, cos = Math.cos(r), sin = Math.sin(r);
  const nw = Math.max(1, Math.round(W * Math.abs(cos) + H * Math.abs(sin))), nh = Math.max(1, Math.round(W * Math.abs(sin) + H * Math.abs(cos)));
  const a = cos, b = sin, c = -sin, d = cos;
  const e = nw / 2 - (a * W) / 2 - (c * H) / 2, f = nh / 2 - (b * W) / 2 - (d * H) / 2;
  const det = a * d - b * c;
  return {
    W, H, nw, nh, deg, m: [a, b, c, d, e, f],
    fwd: (p) => ({ ...p, x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f }),
    inv: (p) => { const x = p.x - e, y = p.y - f; return { ...p, x: (d * x - c * y) / det, y: (-b * x + a * y) / det }; },
  };
}

// ───────────────────────── geometry ─────────────────────────

// Reflection of P across the line through A -> B (spec formula).
export function reflectPoint(P, A, B) {
  const vx = B.x - A.x, vy = B.y - A.y;
  const L2 = vx * vx + vy * vy || 1;
  const t = ((P.x - A.x) * vx + (P.y - A.y) * vy) / L2;
  const px = A.x + t * vx, py = A.y + t * vy;
  return { x: 2 * px - P.x, y: 2 * py - P.y };
}

/*
  Anatomical midline: least-squares line x = a + b*y through the central landmarks (glabella, bridge, nose tip, philtrum, chin),
  evaluated at yTop / yBot. Tilt is clamped to ±15° so a bad landmark cannot swing it.
*/
export function fitAnatomicalMidline(lm, yTop, yBot, ids = MIDLINE_IDS) {
  const pts = ids.map((i) => lm[i]);
  const n = pts.length;
  const my = pts.reduce((s, p) => s + p.y, 0) / n, mx = pts.reduce((s, p) => s + p.x, 0) / n;
  let sxy = 0, syy = 0;
  for (const p of pts) { sxy += (p.y - my) * (p.x - mx); syy += (p.y - my) ** 2; }
  let b = syy > 1e-9 ? sxy / syy : 0;
  const lim = Math.tan((15 * Math.PI) / 180);
  b = Math.max(-lim, Math.min(lim, b));
  const at = (y) => mx + b * (y - my);
  return { A: { x: at(yTop), y: yTop }, B: { x: at(yBot), y: yBot } };
}

// ───────────────────────── pin score ─────────────────────────

export const PIN_K = 4.5;                              // default steepness of the exponential curve (configurable)
export const pinScoreFromError = (meanNormErr, k = PIN_K) => 100 * Math.exp(-k * Math.max(0, meanNormErr));

/*
  pins: [{ id, region, l, r, dl?, dr?, enabled? }]   (enabled === false -> excluded from the score)
  Per-pin error d_i = | reflect(P_left) - P_right |, normalised by S = outer eye-corner distance (pupils only as a fallback;
  S is measured even if those pins are excluded from the average).
*/
export function scorePins(pins, A, B, useComp = false, k = PIN_K, axisFor = null) {
  const eff = (p, d) => (useComp && d ? { x: p.x + d.x, y: p.y + d.y } : p);
  const per = pins.map((p) => {
    const l = eff(p.l, p.dl), r = eff(p.r, p.dr);
    const axis = axisFor ? axisFor(p.region) : { A, B };
    const refl = axis ? reflectPoint(l, axis.A, axis.B) : null;          // no independent axis: not measured
    return { id: p.id, region: p.region, enabled: p.enabled !== false, l, r, refl, d: refl ? Math.hypot(refl.x - r.x, refl.y - r.y) : null };
  });
  const eye = per.find((q) => q.id === 'eye_outer') || per.find((q) => q.id === 'pupil');
  const S = Math.max(1, eye ? Math.hypot(eye.l.x - eye.r.x, eye.l.y - eye.r.y) : 1);
  per.forEach((q) => { q.e = q.d == null ? null : q.d / S; });
  const active = per.filter((q) => q.enabled && q.e != null);
  const mean = (arr) => (arr.length ? arr.reduce((s, q) => s + q.e, 0) / arr.length : null);
  const regions = {};
  for (const reg of REGIONS) {
    const m = mean(active.filter((q) => q.region === reg));
    if (m != null) regions[reg] = pinScoreFromError(m, k);
  }
  const m = mean(active);
  return { score: m == null ? null : pinScoreFromError(m, k), meanErr: m, S, k, per, regions, activeCount: active.length };
}

// ───────────────────────── mask symmetry (fractional / tilted midline) ─────────────────────────

export function maskBBox(mask, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) if (mask[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/*
  Mask IoU across a fractional / tilted midline A->B, by INVERSE mapping with bilinear interpolation:
  for every pixel L on the image-left side, the mirrored mask value is bilinearly sampled at the reflected position, then
      inter += min(a, b)   union += max(a, b)           (fuzzy IoU: exact 0/1 IoU when the mirror lands on pixel centres)
  - background/background pairs add nothing to either sum, so empty background is never symmetry evidence;
  - `valid` (optional Uint8, 0 = uncertain pixel): pairs where either pixel is uncertain are skipped, not counted;
  - pairs whose mirror falls outside the image are unknown, so they are skipped too;
  - union === 0 (empty mask, nothing to compare) returns iou: null instead of NaN / a fake 0 or 1.
  stride: row/column step (2 = 4x faster, for live feedback while a drag is in progress).
*/
export function maskSymmetry(mask, valid, W, H, A, B, { bbox, stride = 1 } = {}) {
  const out = { iou: null, inter: 0, union: 0, used: 0, skipped: 0 };
  bbox = bbox || maskBBox(mask, W, H);
  if (!bbox) return out;
  let a = A, b = B;
  if (b.y < a.y) { a = B; b = A; }
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  if (!(len > 1e-6) || Math.abs(dy) < 1e-6) return out;
  const nx = -dy / len, ny = dx / len, slope = dx / dy;
  const refl = (px, py) => { const s = nx * (px - a.x) + ny * (py - a.y); return [px - 2 * s * nx, py - 2 * s * ny]; };
  let xs0 = bbox.x0, xs1 = bbox.x1 + 1, ys0 = bbox.y0, ys1 = bbox.y1 + 1;
  for (const [cx, cy] of [[bbox.x0, bbox.y0], [bbox.x1 + 1, bbox.y0], [bbox.x0, bbox.y1 + 1], [bbox.x1 + 1, bbox.y1 + 1]]) {
    const [rx, ry] = refl(cx, cy);
    xs0 = Math.min(xs0, rx); xs1 = Math.max(xs1, rx); ys0 = Math.min(ys0, ry); ys1 = Math.max(ys1, ry);
  }
  xs0 = Math.max(0, Math.floor(xs0)); ys0 = Math.max(0, Math.floor(ys0)); xs1 = Math.min(W, Math.ceil(xs1)); ys1 = Math.min(H, Math.ceil(ys1));

  let inter = 0, uni = 0, used = 0, skipped = 0;
  for (let y = ys0; y < ys1; y += stride) {
    const py = y + 0.5;
    const xl = a.x + (py - a.y) * slope;
    const xEnd = Math.min(xs1 - 1, Math.ceil(xl - 0.5) - 1);
    for (let x = xs0; x <= xEnd; x += stride) {
      const L = y * W + x;
      if (valid && !valid[L]) { skipped++; continue; }
      const px = x + 0.5;
      const s = nx * (px - a.x) + ny * (py - a.y);
      const rx = px - 2 * s * nx - 0.5, ry = py - 2 * s * ny - 0.5;       // reflected position in pixel-index coordinates
      const x0 = Math.floor(rx), y0 = Math.floor(ry);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H) { skipped++; continue; }
      const fx = rx - x0, fy = ry - y0, i = y0 * W + x0;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      if (valid && valid[i] * w00 + valid[i + 1] * w10 + valid[i + W] * w01 + valid[i + W + 1] * w11 < 0.5) { skipped++; continue; }
      const m1 = mask[L];
      const m2 = mask[i] * w00 + mask[i + 1] * w10 + mask[i + W] * w01 + mask[i + W + 1] * w11;
      inter += m1 < m2 ? m1 : m2; uni += m1 > m2 ? m1 : m2; used++;
    }
  }
  out.inter = inter; out.union = uni; out.used = used; out.skipped = skipped;
  out.iou = uni > 1e-9 ? inter / uni : null;
  return out;
}

/*
  Constrained "mask midline": the anatomical midline shifted sideways by dx.
    search window   |dx| <= clampFrac * IPD   (default 0.10 * IPD)
    objective       IoU(dx) - lambda * (dx / limit)^2         (the penalty keeps hair / jaw shadows from dragging the line away)
  Coarse 1 px pass (stride 2) -> fine 0.25 px pass -> parabolic sub-sample refinement of the peak.
  Returns { dx, iou (raw, unpenalised), iou0 (at the anatomical line), objective, penalty, limit, atLimit }.
*/
export function searchMaskMidline(mask, valid, W, H, anat, ipd, { clampFrac = 0.1, lambda = 0.03, fineStep = 0.25 } = {}) {
  const bbox = maskBBox(mask, W, H);
  const limit = Math.max(1, clampFrac * ipd);
  const empty = { dx: 0, iou: null, iou0: null, objective: null, penalty: 0, limit, atLimit: false, found: false };
  if (!bbox) return empty;
  const line = (dx) => [{ x: anat.A.x + dx, y: anat.A.y }, { x: anat.B.x + dx, y: anat.B.y }];
  const raw = (dx, stride) => { const [A, B] = line(dx); return maskSymmetry(mask, valid, W, H, A, B, { bbox, stride }).iou; };
  const obj = (dx, stride) => { const v = raw(dx, stride); return v == null ? null : v - lambda * (dx / limit) ** 2; };
  const iou0 = raw(0, 1);
  if (iou0 == null) return empty;

  let best = 0, bestObj = -Infinity;
  for (let dx = -Math.floor(limit); dx <= Math.floor(limit); dx += 1) {
    const o = obj(dx, 2); if (o != null && o > bestObj) { bestObj = o; best = dx; }
  }
  const lo = Math.max(-limit, best - 1.25), hi = Math.min(limit, best + 1.25);
  const xs = [], fs = [];
  let fBest = -Infinity;
  for (let dx = lo; dx <= hi + 1e-9; dx += fineStep) {
    const o = obj(dx, 1); xs.push(dx); fs.push(o == null ? -Infinity : o);
    if (o != null && o > fBest) { fBest = o; best = dx; }
  }
  const k = xs.indexOf(best);
  if (k > 0 && k < xs.length - 1 && Number.isFinite(fs[k - 1]) && Number.isFinite(fs[k + 1])) {
    const den = fs[k - 1] - 2 * fs[k] + fs[k + 1];
    if (den < -1e-12) best += Math.max(-fineStep, Math.min(fineStep, (fineStep * (fs[k - 1] - fs[k + 1])) / (2 * den)));
  }
  best = Math.max(-limit, Math.min(limit, best));
  const iou = raw(best, 1);
  const penalty = lambda * (best / limit) ** 2;
  return { dx: best, iou, iou0, objective: iou == null ? null : iou - penalty, penalty, limit, atLimit: Math.abs(best) >= limit - 0.3, found: true };
}

// ───────────────────────── nose score (independent of the nose itself) ─────────────────────────
/*
  The headline midline is fitted through nose bridge / tip / philtrum, so a crooked or tilted nose drags the line with it and then
  looks symmetric against it. The nose region is therefore scored against a SEPARATE face axis that uses no nose points
  (forehead top 10, glabella 168, chin 152). Three measurements, all normalised by the inter-ocular distance S:
    wings    mirror error of the nostril-wing / nostril-rim pairs
    bridge   distance of the bridge + tip points from the face axis
    septum   distance of the septum / columella points (2, 94 and the middle of the two inner nostril rims 97+326) from the axis
  Single-point distances are doubled (a nose shifted by d scores like a mirror pair that is 2d off).
    err  = 0.20 * wings + 0.30 * bridge + 0.50 * septum
    nose = 100 * exp(-k * NOSE_K_BOOST * err)
*/
export const FACE_AXIS_IDS = [10, 168, 152];
export const NOSE_WING_PAIRS = [[129, 358], [98, 327], [64, 294], [97, 326]];
export const NOSE_AXIS_IDS = [6, 197, 195, 5, 1];
export const NOSE_SEPTUM_IDS = [2, 94];
export const NOSE_SEPTUM_PAIR = [97, 326];                 // inner nostril rims: their middle is the septum centre
export const NOSE_K_BOOST = 2;                             // the nose is the most visible midline feature: steeper curve than the other regions
export const NOSE_WEIGHTS = { wings: 0.2, bridge: 0.3, septum: 0.5 };

export function scoreNose(pts, yTop, yBot, S, k = PIN_K, axisIn) {
  const axis = axisIn !== undefined ? axisIn : robustMidline(pts, yTop, yBot, 'nose');
  if (!axis) return { score: null, err: null, axis: null, uncertainty: null };      // no biased fallback
  const norm = Math.max(1, S);
  const dx = axis.B.x - axis.A.x, dy = axis.B.y - axis.A.y, len = Math.hypot(dx, dy) || 1;
  const dist = (p) => Math.abs((p.x - axis.A.x) * dy - (p.y - axis.A.y) * dx) / len;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const wing = NOSE_WING_PAIRS.map(([a, b]) => {
    const refl = reflectPoint(pts[a], axis.A, axis.B);
    return Math.hypot(refl.x - pts[b].x, refl.y - pts[b].y) / norm;
  });
  const bridge = NOSE_AXIS_IDS.map((i) => (2 * dist(pts[i])) / norm);
  const rimMid = { x: (pts[NOSE_SEPTUM_PAIR[0]].x + pts[NOSE_SEPTUM_PAIR[1]].x) / 2, y: (pts[NOSE_SEPTUM_PAIR[0]].y + pts[NOSE_SEPTUM_PAIR[1]].y) / 2 };
  const septum = [...NOSE_SEPTUM_IDS.map((i) => pts[i]), rimMid].map((p) => (2 * dist(p)) / norm);
  const wingErr = mean(wing), bridgeErr = mean(bridge), septumErr = mean(septum);
  const err = NOSE_WEIGHTS.wings * wingErr + NOSE_WEIGHTS.bridge * bridgeErr + NOSE_WEIGHTS.septum * septumErr;
  return { uncertainty: axis.uncertainty, score: pinScoreFromError(err, k * NOSE_K_BOOST), err, wingErr, bridgeErr, septumErr, axis };
}

// ───────────────────────── mouth score (same idea as the nose) ─────────────────────────
/*
  Scored against the same nose-free face axis (forehead 10, glabella 168, chin 152), so a crooked / canted mouth cannot drag its own reference.
    pairs   mirror error of lip corners (outer + inner) and upper / lower lip outline pairs (a canted mouth shows up as height error here)
    centre  distance of the lip centre points (0 upper, 13 / 14 inner, 17 lower) from the face axis, doubled like the nose
    err  = 0.5 * pairs + 0.5 * centre        mouth = 100 * exp(-k * MOUTH_K_BOOST * err)
*/
export const MOUTH_PAIRS = [[61, 291], [78, 308], [37, 267], [84, 314], [91, 321]];
export const MOUTH_CENTRE_IDS = [0, 13, 14, 17];
export const MOUTH_K_BOOST = 1.5;

export function scoreMouth(pts, yTop, yBot, S, k = PIN_K, axisIn) {
  const axis = axisIn !== undefined ? axisIn : robustMidline(pts, yTop, yBot, 'mouth');
  if (!axis) return { score: null, err: null, axis: null, uncertainty: null };      // no biased fallback
  const norm = Math.max(1, S);
  const dx = axis.B.x - axis.A.x, dy = axis.B.y - axis.A.y, len = Math.hypot(dx, dy) || 1;
  const dist = (p) => Math.abs((p.x - axis.A.x) * dy - (p.y - axis.A.y) * dx) / len;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const pairs = MOUTH_PAIRS.map(([a, b]) => {
    const refl = reflectPoint(pts[a], axis.A, axis.B);
    return Math.hypot(refl.x - pts[b].x, refl.y - pts[b].y) / norm;
  });
  const centre = MOUTH_CENTRE_IDS.map((i) => (2 * dist(pts[i])) / norm);
  const pairErr = mean(pairs), centreErr = mean(centre), err = 0.5 * pairErr + 0.5 * centreErr;
  return { uncertainty: axis.uncertainty, score: pinScoreFromError(err, k * MOUTH_K_BOOST), err, pairErr, centreErr, axis };
}

// ───────────────────────── eyes score ─────────────────────────
/*
  The eyes were scored from their 4 corner points only, so a drooping lid or a smaller / more closed eye changed nothing.
  Now: corners + upper-lid and lower-lid points (the eye OPENING), all mirrored about the same nose-free face axis
  (forehead 10, glabella 168, chin 152). The iris points stay out (gaze moves them without any asymmetry of the face).
    err = mean mirror error of the pairs / IPD          eyes = 100 * exp(-k * EYES_K_BOOST * err)
  The mean puts equal weight on the corners (position / canting) and the lid points (opening / droop).
*/
export const EYE_PAIRS = [[133, 362], [33, 263], [159, 386], [158, 385], [160, 387], [145, 374], [144, 373], [153, 380]];
export const EYES_K_BOOST = 2.5;

export function scoreEyes(pts, yTop, yBot, S, k = PIN_K, axisIn, skip) {
  const axis = axisIn !== undefined ? axisIn : robustMidline(pts, yTop, yBot, 'eyes');
  if (!axis) return { score: null, err: null, axis: null, uncertainty: null };      // no biased fallback
  const norm = Math.max(1, S);
  const errs = EYE_PAIRS.filter(([a, b]) => !(skip && (skip.has(a) || skip.has(b)))).map(([a, b]) => {
    const refl = reflectPoint(pts[a], axis.A, axis.B);
    return Math.hypot(refl.x - pts[b].x, refl.y - pts[b].y) / norm;
  });
  const err = errs.reduce((t, v) => t + v, 0) / errs.length;
  return { uncertainty: axis.uncertainty, score: pinScoreFromError(err, k * EYES_K_BOOST), err, axis };
}

// ───────────────────────── nose measured from the PIXELS (mirror similarity) ─────────────────────────
/*
  The face mesh is a template fitted to the photo: it pulls a crooked nose back towards a symmetric one, so landmark-only nose scores
  stay high. This compares what the photo really shows: the left half of a region against the mirrored right half, about the face axis,
  exactly what the "left side / right side" views let a person judge by eye.
  Features (lighting-tolerant, so shading alone does not count as asymmetry):
    hp    luminance minus its heavy blur   (local structure: nostrils, alar creases, bridge highlight)
    grad  edge strength of the blurred luminance
  Result = mean of the zero-mean normalised correlations (Pearson) of the two features, 1 = mirror image, ~0 = unrelated.
  gray: luminance (W*H).  axis: { A, B } face axis.  Region: rows ya..yb, hw px either side of the axis.
*/
function gaussBlur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float64Array(2 * r + 1);
  let t = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); t += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= t;
  const tmp = new Float64Array(w * h), out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))];
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = v;
  }
  return out;
}

export function mirrorNcc(gray, W, H, axis, ya, yb, hw, sigma = 2.3) {
  const slope = (axis.B.x - axis.A.x) / ((axis.B.y - axis.A.y) || 1);
  const xAt = (y) => axis.A.x + (y - axis.A.y) * slope;
  const pad = Math.ceil(sigma * 8) + 4;
  const xa = Math.max(0, Math.floor(Math.min(xAt(ya), xAt(yb)) - hw - pad)), xb = Math.min(W, Math.ceil(Math.max(xAt(ya), xAt(yb)) + hw + pad));
  const y0 = Math.max(0, Math.floor(ya - pad)), y1 = Math.min(H, Math.ceil(yb + pad));
  const w = xb - xa, h = y1 - y0;
  if (w < 8 || h < 4 || !(yb - ya >= 3) || hw < 4) return null;
  const win = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) win[y * w + x] = gray[(y0 + y) * W + xa + x];
  const g1 = gaussBlur(win, w, h, sigma), g2 = gaussBlur(win, w, h, sigma * 5);
  const hp = new Float64Array(w * h), gm = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, gx = g1[y * w + Math.min(w - 1, x + 1)] - g1[y * w + Math.max(0, x - 1)], gy = g1[Math.min(h - 1, y + 1) * w + x] - g1[Math.max(0, y - 1) * w + x];
    hp[i] = g1[i] - g2[i]; gm[i] = Math.hypot(gx, gy);
  }
  const samp = (F, x, y) => {
    x -= xa; y -= y0;
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return null;
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, i = iy * w + ix;
    return F[i] * (1 - fx) * (1 - fy) + F[i + 1] * fx * (1 - fy) + F[i + w] * (1 - fx) * fy + F[i + w + 1] * fx * fy;
  };
  const dx = axis.B.x - axis.A.x, dy = axis.B.y - axis.A.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const one = (F) => {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = Math.ceil(ya); y < yb; y++) for (let u = 1; u <= hw; u++) {
      const px = xAt(y) - u, py = y, sd = nx * (px - axis.A.x) + ny * (py - axis.A.y);
      const a = samp(F, px, py), b = samp(F, px - 2 * sd * nx, py - 2 * sd * ny);
      if (a == null || b == null) continue;
      n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
    if (n < 20) return null;
    const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
    return va > 1e-9 && vb > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : null;
  };
  const c1 = one(hp), c2 = one(gm);
  return c1 == null || c2 == null ? null : (c1 + c2) / 2;
}

/*
  Pixel score of one region (nose or mouth). The region is compared with the face's own reference (the eyes, same photo, same light,
  same sharpness), so poor light or a soft photo lowers both and cancels out:  r = region / eyes.
  score = 100 * clamp((r - 0.25) / 0.60).  Returns null when it cannot be trusted (no pixels, the eyes themselves don't mirror well).
*/
export const NOSE_PIXEL_WEIGHT = 0.5;
export const MOUTH_PIXEL_WEIGHT = 0.5;
function regionPixels(gray, W, H, axis, lm, ipd, rows, hw) {
  const sigma = Math.max(1.5, 0.026 * ipd);
  const eyeY = (lm[33].y + lm[263].y) / 2;
  const region = mirrorNcc(gray, W, H, axis, rows[0], rows[1], hw, sigma);
  const eyes = mirrorNcc(gray, W, H, axis, eyeY - 0.18 * ipd, eyeY + 0.2 * ipd, 0.56 * ipd, sigma);
  if (region == null || eyes == null || eyes < 0.45) return null;
  const r = Math.max(0, region) / eyes;
  return { score: 100 * Math.max(0, Math.min(1, (r - 0.25) / 0.6)), nose: region, region, ref: eyes, ratio: r };
}
export function scoreNosePixels(gray, W, H, axis, lm, ipd) {
  return regionPixels(gray, W, H, axis, lm, ipd, [lm[6].y + 0.1 * ipd, lm[94].y + 0.04 * ipd], 0.34 * ipd);
}
export function scoreMouthPixels(gray, W, H, axis, lm, ipd) {
  return regionPixels(gray, W, H, axis, lm, ipd, [lm[0].y - 0.12 * ipd, lm[17].y + 0.12 * ipd], 0.45 * ipd);
}

// ───────────────────────── total ─────────────────────────

export const WEIGHTS = { mask: 0.25, pins: 0.75 };
// A face-skin silhouette is >90% self-similar for almost every face (outline, hair line and ears dominate it), so a raw IoU would
// inflate every total. The mask term is therefore stretched: IoU 0.80 -> 0 points, IoU 1.00 -> 100 points.
export const MASK_FLOOR = 0.8;
export const maskPoints = (iou) => Math.max(0, Math.min(100, ((iou - MASK_FLOOR) / (1 - MASK_FLOOR)) * 100));

/*
  Total = 0.25 * Score_mask + 0.75 * Score_pins (EXPERIMENTAL index: weights, k and MASK_FLOOR are not validated), both 0..100. A missing part (no usable mask / every pin excluded) is dropped and the
  remaining one carries the full weight, and `basis` says which parts were used so the UI can be honest about it.
*/
export function combine(pinRes, maskIoUValue, weights = WEIGHTS) {
  const maskScore = maskIoUValue == null ? null : maskPoints(maskIoUValue);
  const pinsScore = pinRes.score == null ? null : Math.max(0, Math.min(100, pinRes.score));
  let total = null, basis = 'none';
  if (maskScore != null && pinsScore != null) { total = (weights.mask * maskScore + weights.pins * pinsScore) / (weights.mask + weights.pins); basis = 'both'; }
  else if (maskScore != null) { total = maskScore; basis = 'mask'; }
  else if (pinsScore != null) { total = pinsScore; basis = 'pins'; }
  return { total, basis, maskScore, pinsScore, regions: { ...pinRes.regions }, meanErr: pinRes.meanErr, S: pinRes.S, k: pinRes.k, per: pinRes.per, activeCount: pinRes.activeCount };
}

// 0..4 verdict tier used for the skull's words and mood.
export function tierOf(score) {
  if (score == null) return 3;
  if (score >= 92) return 0;
  if (score >= 84) return 1;
  if (score >= 74) return 2;
  if (score >= 60) return 3;
  return 4;
}
