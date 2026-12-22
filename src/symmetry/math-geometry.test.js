// Zero-dependency tests for the symmetry maths.   Run:  node src/symmetry/math-geometry.test.js   (or: npm run test:math)
import assert from 'node:assert/strict';
import {
  eulerFromMatrix, rotationFromMatrix, rollFromEyes, rollCrossCheck, unrotate3D, makeRotation, reflectPoint, fitAnatomicalMidline,
  scorePins, PIN_K, pinScoreFromError, maskSymmetry, searchMaskMidline, combine, poseFromAngles, cheekNoseRatio, tierOf, PAIRS, REGIONS,
} from './math.js';

let n = 0, group = '';
const section = (s) => { group = s; console.log(s); };
const ok = (name, fn) => { try { fn(); } catch (e) { console.error(`  ✗ [${group}] ${name}`); throw e; } n++; console.log('  ✓', name); };
const near = (a, b, eps, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);
const rad = (d) => (d * Math.PI) / 180;

// column-major 4x4 for R = Rz(roll) Ry(turn) Rx(nod), camera axes (x right, y up, z towards viewer)
function matrix(rollD, turnD, nodD, scale = 1) {
  const [g, b, a] = [rad(rollD), rad(turnD), rad(nodD)];
  const Rz = [[Math.cos(g), -Math.sin(g), 0], [Math.sin(g), Math.cos(g), 0], [0, 0, 1]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const R = mul(Rz, mul(Ry, Rx));
  const m = new Array(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c] * scale;     // column-major
  m[12] = 3; m[13] = -2; m[14] = -40; m[15] = 1;
  return { m, R };
}

// ───────────────────────────────────────────────────────────
section('matrix layout + Euler angles');
ok('column-major indexing: element r_ij lives at m[j*4+i]', () => {
  const { m, R } = matrix(10, 20, 30);
  const rot = rotationFromMatrix(m);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(rot.R[i][j], R[i][j], 1e-12, `r${i}${j}`);
  assert.ok(rot.ok); near(rot.det, 1, 1e-9);
});
ok('Euler extraction follows the spec formulas (pitch=turn, yaw=nod, roll)', () => {
  const e = eulerFromMatrix(matrix(12, 7, -4).m);
  near(e.roll, 12, 1e-9); near(e.pitch, 7, 1e-9); near(e.yaw, -4, 1e-9); assert.equal(e.gimbal, false);
});
ok('Euler extraction ignores uniform scale baked into the matrix', () => {
  const e = eulerFromMatrix(matrix(-9, 3, 5, 1).m);
  near(e.roll, -9, 1e-9); near(e.pitch, 3, 1e-9); near(e.yaw, 5, 1e-9);
  assert.ok(rotationFromMatrix(matrix(0, 0, 0, 14.2).m).ok, 'scaled-but-orthogonal block still accepted');
});
ok('gimbal lock (turn = ±90°): no NaN, roll := 0, rotation still reproduced', () => {
  for (const turn of [90, -90]) {
    const { m, R } = matrix(0, turn, 25);
    const e = eulerFromMatrix(m);
    assert.equal(e.gimbal, true); assert.ok([e.pitch, e.yaw, e.roll].every(Number.isFinite));
    near(e.roll, 0, 1e-9); near(Math.abs(e.pitch), 90, 1e-6); near(e.yaw, 25, 1e-6);
    // rebuild R from the angles and compare
    const re = matrix(e.roll, e.pitch, e.yaw).R;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(re[i][j], R[i][j], 1e-9, `r${i}${j}@${turn}`);
  }
});
ok('near-gimbal angles stay finite and accurate', () => {
  const e = eulerFromMatrix(matrix(4, 89.9, 10).m);
  assert.ok([e.pitch, e.yaw, e.roll].every(Number.isFinite)); near(e.pitch, 89.9, 1e-6);
});
ok('unreliable matrices are rejected (missing, NaN, reflection, not orthogonal)', () => {
  assert.equal(rotationFromMatrix(null).ok, false);
  assert.equal(rotationFromMatrix(new Array(16).fill(NaN)).ok, false);
  const refl = matrix(0, 0, 0).m.slice(); refl[0] = -1;                       // det < 0
  assert.equal(rotationFromMatrix(refl).ok, false);
  const skew = matrix(0, 0, 0).m.slice(); skew[4] = 0.7;                      // columns no longer orthogonal
  assert.equal(rotationFromMatrix(skew).ok, false);
});

section('dual roll cross-check');
ok('eye-line roll agrees with matrix roll (sign convention: y-up, counter-clockwise +)', () => {
  // face rolled +8° counter-clockwise on screen: the subject-left eye (image-right) is higher, i.e. smaller y
  const t = rad(8);
  const lm = []; lm[33] = { x: 100, y: 200 }; lm[263] = { x: 100 + 200 * Math.cos(t), y: 200 - 200 * Math.sin(t) };
  near(rollFromEyes(lm), 8, 1e-9);
  assert.equal(rollCrossCheck(8.2, rollFromEyes(lm)).agree, true);
});
ok('disagreement > 5° (or a missing value) flags the pose as unreliable', () => {
  assert.equal(rollCrossCheck(2, 9).agree, false);
  near(rollCrossCheck(2, 9).diff, 7, 1e-9);
  assert.equal(rollCrossCheck(null, 3).agree, false);
  assert.equal(rollCrossCheck(179, -179).agree, true, 'wrap-around at ±180°');
});

// ───────────────────────────────────────────────────────────
section('3D un-rotation  P\' = R^T (P - O) + O');
const front = [[0, 0, 0], [30, 5, 8], [-30, 5, 8], [18, -40, 12], [-18, -40, 12], [0, 20, 15], [0, -60, 5], [45, 30, -20]];
function observe(m, R, O) {
  return front.map(([x, y, z]) => {
    const v = [0, 1, 2].map((r) => R[r][0] * x + R[r][1] * y + R[r][2] * z);
    return { x: O.x + v[0], y: O.y - v[1], z: O.z - v[2] };                 // camera axes -> image axes
  });
}
ok('restores x, y AND z of a turned + nodded + rolled face', () => {
  const { m, R } = matrix(5, 9, 6);
  const O = { x: 400, y: 300, z: 7 };
  const out = unrotate3D(observe(m, R, O), m, 0);
  front.forEach(([x, y, z], i) => { near(out[i].x, O.x + x, 1e-9, 'x'); near(out[i].y, O.y - y, 1e-9, 'y'); near(out[i].z, O.z - z, 1e-9, 'z'); });
});
ok('the origin landmark does not move; identity rotation changes nothing', () => {
  const pts = observe(matrix(0, 0, 0).m, matrix(0, 0, 0).R, { x: 50, y: 60, z: 0 });
  const out = unrotate3D(pts, matrix(0, 0, 0).m, 3);
  pts.forEach((p, i) => { near(out[i].x, p.x, 1e-9); near(out[i].y, p.y, 1e-9); });
});
ok('returns null (correction disabled) for an untrustworthy matrix', () => {
  assert.equal(unrotate3D([{ x: 0, y: 0, z: 0 }], null, 0), null);
  assert.equal(unrotate3D([{ x: 0, y: 0, z: 0 }], new Array(16).fill(0), 0), null);
});

section('one affine transform for image + landmarks + masks');
ok('fwd/inv are exact inverses and match the canvas matrix numbers', () => {
  const T = makeRotation(640, 480, 13.7);
  for (const p of [{ x: 0, y: 0 }, { x: 320, y: 240 }, { x: 639, y: 479 }, { x: 12.25, y: 400.5 }]) {
    const q = T.inv(T.fwd(p)); near(q.x, p.x, 1e-9); near(q.y, p.y, 1e-9);
  }
  const c = T.fwd({ x: 320, y: 240 }); near(c.x, T.nw / 2, 1e-9); near(c.y, T.nh / 2, 1e-9);   // centre stays the centre
  const [a, b, cc, d, e, f] = T.m, p = { x: 100, y: 50 };
  near(a * p.x + cc * p.y + e, T.fwd(p).x, 1e-12); near(b * p.x + d * p.y + f, T.fwd(p).y, 1e-12);
});
ok('rotating by -roll levels the eye line', () => {
  const t = rad(8), eyeL = { x: 100, y: 200 }, eyeR = { x: 100 + 200 * Math.cos(t), y: 200 - 200 * Math.sin(t) };
  const lm = []; lm[33] = eyeL; lm[263] = eyeR;
  const T = makeRotation(640, 480, 8);                                       // canvas rotate: + = clockwise on screen
  const a = T.fwd(eyeL), b = T.fwd(eyeR);
  near(a.y, b.y, 1e-9, 'eyes level after the transform');
});

// ───────────────────────────────────────────────────────────
section('reflection + anatomical midline');
ok('vertical line', () => {
  const p = reflectPoint({ x: 70, y: 40 }, { x: 100, y: 0 }, { x: 100, y: 200 }); near(p.x, 130, 1e-12); near(p.y, 40, 1e-12);
});
ok('tilted line (y = x) and involution', () => {
  const A = { x: 0, y: 0 }, B = { x: 1, y: 1 }, q = reflectPoint({ x: 3, y: 1 }, A, B);
  near(q.x, 1, 1e-12); near(q.y, 3, 1e-12);
  const b = reflectPoint(q, A, B); near(b.x, 3, 1e-12); near(b.y, 1, 1e-12);
});
ok('a point on the line is its own mirror; distance to the line is preserved', () => {
  const A = { x: 10, y: 0 }, B = { x: 30, y: 100 }, on = { x: 20, y: 50 };
  const r = reflectPoint(on, A, B); near(r.x, 20, 1e-12); near(r.y, 50, 1e-12);
});
ok('least-squares midline through central landmarks recovers a tilted axis', () => {
  const lm = []; const tilt = Math.tan(rad(4));
  [[168, 100], [6, 140], [1, 200], [164, 250], [152, 330]].forEach(([i, y]) => { lm[i] = { x: 300 + tilt * (y - 100), y }; });
  const m = fitAnatomicalMidline(lm, 50, 380);
  near((m.B.x - m.A.x) / (m.B.y - m.A.y), tilt, 1e-9); near(m.A.x, 300 + tilt * (50 - 100), 1e-9);
});

// ───────────────────────────────────────────────────────────
section('mask symmetry (subpixel, tilted, edge cases)');
const W = 400, H = 400;
function ellipse(cx, cy, rx, ry, tiltDeg = 0, rxRightExtra = 0) {
  const m = new Uint8Array(W * H), t = rad(tiltDeg), c = Math.cos(t), s = Math.sin(t);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy, u = dx * c + dy * s, v = -dx * s + dy * c, r = rx + (dx > 0 ? rxRightExtra : 0);
    if ((u * u) / (r * r) + (v * v) / (ry * ry) <= 1) m[y * W + x] = 1;
  }
  return m;
}
const V = (x) => [{ x, y: 0 }, { x, y: 400 }];
ok('100%: symmetric mask about its axis', () => {
  const [A, B] = V(200); near(maskSymmetry(ellipse(200, 200, 90, 130), null, W, H, A, B).iou, 1, 1e-9);
});
ok('0%: mask lives only on one side of the line', () => {
  const m = new Uint8Array(W * H); for (let y = 100; y < 300; y++) for (let x = 120; x < 180; x++) m[y * W + x] = 1;
  const [A, B] = V(200); assert.equal(maskSymmetry(m, null, W, H, A, B).iou, 0);
});
ok('empty mask -> null, never NaN / 0 / 1', () => {
  const [A, B] = V(200); const r = maskSymmetry(new Uint8Array(W * H), null, W, H, A, B);
  assert.equal(r.iou, null);
  const r2 = maskSymmetry(ellipse(200, 200, 90, 130), null, W, H, { x: 5, y: 10 }, { x: 5, y: 10 }); // degenerate line
  assert.equal(r2.iou, null);
});
ok('background is not symmetry evidence: tiny blob scores by its own overlap, not by the empty frame', () => {
  const m = new Uint8Array(W * H); for (let y = 195; y < 205; y++) for (let x = 190; x < 200; x++) m[y * W + x] = 1;   // only left of x=200
  const [A, B] = V(200); assert.equal(maskSymmetry(m, null, W, H, A, B).iou, 0);
});
ok('fractional midline: axis at 213.37 px is found by an interpolated mirror (subpixel)', () => {
  const m = ellipse(213.37, 200, 90, 130), at = (x) => maskSymmetry(m, null, W, H, ...V(x)).iou;
  assert.ok(at(213.37) > at(213) && at(213.37) > at(213.75) && at(213.37) > 0.99, `${at(213.37)}`);
});
ok('half-pixel shifted line differs from integer line by a small, bounded amount', () => {
  const m = ellipse(200, 200, 90, 130), a = maskSymmetry(m, null, W, H, ...V(200)).iou, b = maskSymmetry(m, null, W, H, ...V(200.5)).iou;
  assert.ok(b < a && a - b < 0.02);
});
ok('tilted face + tilted midline = ~100%; a vertical line scores lower', () => {
  const m = ellipse(200, 200, 90, 130, 8), t = rad(8);
  const top = { x: 200 + 130 * Math.sin(t), y: 200 - 130 * Math.cos(t) }, bot = { x: 200 - 130 * Math.sin(t), y: 200 + 130 * Math.cos(t) };
  const tilted = maskSymmetry(m, null, W, H, top, bot).iou, vert = maskSymmetry(m, null, W, H, ...V(200)).iou;
  near(tilted, 1, 0.01); assert.ok(vert < tilted);
});
ok('uncertain pixels are excluded, not counted as missing anatomy', () => {
  const m = ellipse(200, 200, 90, 130);
  const valid = new Uint8Array(W * H).fill(1);
  for (let y = 150; y < 250; y++) for (let x = 112; x < 140; x++) { m[y * W + x] = 0; valid[y * W + x] = 0; }   // a shadow band on the left cheek, marked uncertain
  const without = maskSymmetry(m, null, W, H, ...V(200)), withValid = maskSymmetry(m, valid, W, H, ...V(200));
  assert.ok(withValid.iou > without.iou && withValid.skipped > 0 && withValid.iou > 0.99, `${without.iou} ${withValid.iou}`);
});
ok('mirror falling outside the image is skipped (face cut by the frame) without NaN', () => {
  const m = ellipse(370, 200, 80, 100); const r = maskSymmetry(m, null, W, H, ...V(370));   // right half is cut by the frame
  assert.ok(Number.isFinite(r.iou) && r.skipped > 0);
});
ok('stride 2 (live preview) stays close to the full computation', () => {
  const m = ellipse(200, 200, 90, 130, 0, 12), f = maskSymmetry(m, null, W, H, ...V(203)).iou, q = maskSymmetry(m, null, W, H, ...V(203), { stride: 2 }).iou;
  near(f, q, 0.02);
});

section('constrained mask midline');
ok('finds the axis inside the ±0.10·IPD window with sub-pixel precision', () => {
  const m = ellipse(206.5, 200, 90, 130), anat = { A: { x: 200, y: 60 }, B: { x: 200, y: 340 } };
  const r = searchMaskMidline(m, null, W, H, anat, 120);                    // limit = 12 px
  near(r.dx, 6.5, 0.3); assert.ok(r.iou > 0.99 && r.iou > r.iou0 && r.atLimit === false && r.limit === 12);
});
ok('NEVER leaves the window: a face whose axis is far away is clamped to ±0.10·IPD', () => {
  const m = ellipse(240, 200, 90, 130), anat = { A: { x: 200, y: 60 }, B: { x: 200, y: 340 } };
  const r = searchMaskMidline(m, null, W, H, anat, 120);
  assert.ok(Math.abs(r.dx) <= 12 + 1e-9 && r.atLimit === true, `dx=${r.dx}`);
});
ok('regularisation: a hair blob on one side cannot drag the line the whole way', () => {
  const m = ellipse(200, 200, 90, 130);
  for (let y = 120; y < 280; y++) for (let x = 292; x < 300; x++) m[y * W + x] = 1;    // asymmetric "hair" strip
  const anat = { A: { x: 200, y: 60 }, B: { x: 200, y: 340 } };
  const strong = searchMaskMidline(m, null, W, H, anat, 120, { lambda: 0.5 }), none = searchMaskMidline(m, null, W, H, anat, 120, { lambda: 0 });
  assert.ok(Math.abs(strong.dx) <= Math.abs(none.dx) + 1e-9 && strong.penalty >= 0);
});
ok('empty mask: search reports found:false, dx 0', () => {
  const r = searchMaskMidline(new Uint8Array(W * H), null, W, H, { A: { x: 200, y: 60 }, B: { x: 200, y: 340 } }, 120);
  assert.equal(r.found, false); assert.equal(r.dx, 0);
});

// ───────────────────────────────────────────────────────────
section('pin score + total: boundaries');
const pinsOf = (dx, extra = {}) => [
  { id: 'pupil', region: 'eyes', l: { x: 140, y: 100 }, r: { x: 260, y: 100 }, ...extra },
  { id: 'lip_corner', region: 'mouth', l: { x: 160, y: 200 }, r: { x: 240 + dx, y: 200 } },
];
const LINE = [{ x: 200, y: 0 }, { x: 200, y: 400 }];
ok('curve boundaries: 0 error = 100, huge error -> ~0, monotonic, configurable k', () => {
  near(pinScoreFromError(0), 100, 1e-12); assert.ok(pinScoreFromError(50) < 1e-6);
  assert.ok(pinScoreFromError(0.05) > pinScoreFromError(0.1));
  near(pinScoreFromError(0.1, 2), 100 * Math.exp(-0.2), 1e-9); near(pinScoreFromError(-1), 100, 1e-12);
});
ok('mirrored pins = 100; offsets are normalised by the inter-ocular distance', () => {
  near(scorePins(pinsOf(0), ...LINE).score, 100, 1e-9);
  const r = scorePins(pinsOf(6), ...LINE); near(r.S, 120, 1e-9); near(r.meanErr, 0.025, 1e-9); near(r.score, 100 * Math.exp(-PIN_K * 0.025), 1e-9);
  near(scorePins(pinsOf(6), ...LINE, false, 5).score, 100 * Math.exp(-5 * 0.025), 1e-9);
});
ok('excluded pins leave the average; all excluded -> score null (not NaN)', () => {
  const pins = pinsOf(30); pins[1].enabled = false;
  near(scorePins(pins, ...LINE).score, 100, 1e-9);
  pins[0].enabled = false; const r = scorePins(pins, ...LINE); assert.equal(r.score, null); assert.equal(r.activeCount, 0);
  assert.equal(combine(r, null).total, null);
});
ok('pose-compensation offsets only count when enabled', () => {
  const pins = pinsOf(0); pins[1].dr = { x: -6, y: 0 }; pins[1].r = { x: 246, y: 200 };
  assert.ok(scorePins(pins, ...LINE, false).score < 99); near(scorePins(pins, ...LINE, true).score, 100, 1e-9);
});
ok('total = 0.6 mask + 0.4 pins; missing parts hand the full weight to the other; always inside 0..100', () => {
  const pr = scorePins(pinsOf(0), ...LINE);
  near(combine(pr, 0.9).total, 0.25 * 50 + 0.75 * 100, 1e-9); assert.equal(combine(pr, 0.9).basis, 'both');
  near(combine(pr, null).total, 100, 1e-9); assert.equal(combine(pr, null).basis, 'pins');
  near(combine({ ...pr, score: null, regions: {} }, 0.9).total, 50, 1e-9);
  for (const iou of [0, 0.5, 1, 1.4, -0.2]) { const t = combine(scorePins(pinsOf(400), ...LINE), iou).total; assert.ok(t >= 0 && t <= 100); }
});
ok('region list + pair table are consistent (unique ids, known regions, mirror indices distinct)', () => {
  assert.equal(new Set(PAIRS.map((p) => p.id)).size, PAIRS.length);
  const seen = new Set();
  for (const p of PAIRS) { assert.ok(REGIONS.includes(p.region), p.id); assert.notEqual(p.l, p.r); assert.ok(!seen.has(p.l) && !seen.has(p.r), 'index reused ' + p.id); seen.add(p.l); seen.add(p.r); }
  assert.deepEqual(REGIONS.sort(), ['brows', 'cheeks', 'chin', 'eyes', 'jaw', 'mouth', 'nose']);
  assert.equal(PAIRS.find((p) => p.id === 'pupil').optional, true);
});
ok('pose gate + tiers', () => {
  assert.equal(poseFromAngles({ pitch: 3, yaw: 2 }, 1.1).level, 'ok');
  assert.equal(poseFromAngles({ pitch: 8, yaw: 2 }, 1.1).level, 'compensate');
  assert.equal(poseFromAngles({ pitch: 13, yaw: 0 }, 1.1).level, 'warn');
  assert.equal(poseFromAngles({ pitch: 1, yaw: 1 }, 1.3).level, 'ok');       // crooked nose, camera-facing head
  assert.equal(poseFromAngles({ pitch: 4, yaw: 1 }, 1.3).level, 'warn');
  const lm = []; lm[234] = { x: 100 }; lm[454] = { x: 300 }; lm[1] = { x: 190 };
  near(cheekNoseRatio(lm).ratio, 110 / 90, 1e-9);
  assert.equal([95, 85, 75, 60, 20].map(tierOf).join(), '0,1,2,3,4');
});

console.log(`\n${n} checks passed`);
