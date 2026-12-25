// Run:  node scripts/symmetry-test.mjs      (pure maths checks, no browser needed)
import assert from 'node:assert/strict';
import {
  eulerFromMatrix, unrotateLandmarks, reflectPoint, scorePins, pinScoreFromError, maskIoU, searchMidline,
  combine, poseFromAngles, cheekNoseRatio, tierOf,
} from '../src/symmetry/math.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ✓', name); };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} expected ${b}, got ${a}`);
const rad = (d) => (d * Math.PI) / 180;

// column-major matrix for R = Rz(roll) * Ry(turn) * Rx(nod)  (camera space: x right, y up, z towards viewer)
function matrix(rollD, turnD, nodD, t = [10, -4, -50]) {
  const [g, b, a] = [rad(rollD), rad(turnD), rad(nodD)];
  const Rz = [[Math.cos(g), -Math.sin(g), 0], [Math.sin(g), Math.cos(g), 0], [0, 0, 1]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const R = mul(Rz, mul(Ry, Rx));
  const m = new Array(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c];
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return { m, R };
}

console.log('pose');
ok('euler angles follow the spec formulas', () => {
  const { m } = matrix(12, 7, -4);
  const e = eulerFromMatrix(m);
  near(e.roll, 12, 1e-6, 'roll'); near(e.pitch, 7, 1e-6, 'pitch (spec formula = turn)'); near(e.yaw, -4, 1e-6, 'yaw (spec formula = nod)');
});
ok('pose gate thresholds', () => {
  assert.equal(poseFromAngles({ pitch: 3, yaw: 2, roll: 0 }, 1.1).level, 'ok');
  assert.equal(poseFromAngles({ pitch: 8, yaw: 2, roll: 0 }, 1.1).level, 'compensate');
  assert.equal(poseFromAngles({ pitch: 1, yaw: -9, roll: 0 }, 1.1).level, 'compensate');
  assert.equal(poseFromAngles({ pitch: 13, yaw: 0, roll: 0 }, 1.1).level, 'warn');
  assert.equal(poseFromAngles({ pitch: 2, yaw: 1, roll: 0 }, 1.3).level, 'warn');
  assert.equal(poseFromAngles({ pitch: 16, yaw: 0, roll: 0 }, 1).severe, true);
});
ok('un-rotation restores a frontal face', () => {
  // frontal "face" in camera axes (x right, y up, z towards viewer), then turned 9° and nodded 6°
  const front = [[0, 0, 0], [30, 5, 8], [-30, 5, 8], [18, -40, 12], [-18, -40, 12], [0, 20, 15], [0, -60, 5]];
  const { m, R } = matrix(0, 9, 6);
  const O = { x: 400, y: 300, z: 0 };
  const seen = front.map(([x, y, z]) => {
    const v = [0, 1, 2].map((r) => R[r][0] * x + R[r][1] * y + R[r][2] * z);       // observed offsets (camera axes)
    return { x: O.x + v[0], y: O.y - v[1], z: O.z - v[2] };                          // -> image axes
  });
  const out = unrotateLandmarks(seen, m, 0);
  front.forEach(([x, y], i) => { near(out[i].x, O.x + x, 1e-6, 'x' + i); near(out[i].y, O.y - y, 1e-6, 'y' + i); });
});
ok('cheek / nose ratio', () => {
  const lm = []; lm[234] = { x: 100 }; lm[454] = { x: 300 }; lm[1] = { x: 190 };
  const r = cheekNoseRatio(lm);
  near(r.ratio, 110 / 90, 1e-9); assert.equal(r.towards, 'left');
});

console.log('geometry + pins');
ok('reflection (vertical + tilted line)', () => {
  const p = reflectPoint({ x: 70, y: 40 }, { x: 100, y: 0 }, { x: 100, y: 200 });
  near(p.x, 130, 1e-9); near(p.y, 40, 1e-9);
  const q = reflectPoint({ x: 3, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 1 });     // across y = x
  near(q.x, 1, 1e-9); near(q.y, 3, 1e-9);
  const back = reflectPoint(q, { x: 0, y: 0 }, { x: 1, y: 1 });
  near(back.x, 3, 1e-9); near(back.y, 1, 1e-9);
});
ok('exponential score curve', () => {
  near(pinScoreFromError(0), 100, 1e-12);
  near(pinScoreFromError(0.1), 100 * Math.exp(-0.35), 1e-9);
});
ok('perfectly mirrored pins score 100; offsets lower it, normalised by inter-ocular distance', () => {
  const mk = (dxR) => [
    { id: 'pupil', region: 'eyes', l: { x: 140, y: 100 }, r: { x: 260, y: 100 } },
    { id: 'lip_corner', region: 'mouth', l: { x: 160, y: 200 }, r: { x: 240 + dxR, y: 200 } },
  ];
  const A = { x: 200, y: 0 }, B = { x: 200, y: 400 };
  near(scorePins(mk(0), A, B).score, 100, 1e-9);
  const r = scorePins(mk(6), A, B);                       // 6 px off, S = 120  -> e = 0.05 for the lip, 0.025 mean
  near(r.S, 120, 1e-9); near(r.meanErr, 0.025, 1e-9); near(r.score, 100 * Math.exp(-3.5 * 0.025), 1e-9);
  assert.ok(r.regions.mouth < r.regions.eyes);
});
ok('pose compensation offsets are applied only when enabled', () => {
  const pins = [
    { id: 'pupil', region: 'eyes', l: { x: 140, y: 100 }, r: { x: 260, y: 100 } },
    { id: 'lip_corner', region: 'mouth', l: { x: 160, y: 200 }, r: { x: 246, y: 200 }, dr: { x: -6, y: 0 } },
  ];
  const A = { x: 200, y: 0 }, B = { x: 200, y: 400 };
  assert.ok(scorePins(pins, A, B, false).score < 99);
  near(scorePins(pins, A, B, true).score, 100, 1e-9);
});

console.log('mask');
const W = 400, H = 400;
function ellipse(cx, cy, rx, ry, tiltDeg = 0, skew = 0) {
  const m = new Uint8Array(W * H), t = rad(tiltDeg), c = Math.cos(t), s = Math.sin(t);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
    const u = dx * c + dy * s, v = -dx * s + dy * c;
    const rxx = rx + skew * (dx > 0 ? 1 : 0);
    if ((u * u) / (rxx * rxx) + (v * v) / (ry * ry) <= 1) m[y * W + x] = 1;
  }
  return m;
}
ok('IoU of a symmetric mask about its axis is ~1', () => {
  const m = ellipse(200, 200, 90, 130);
  near(maskIoU(m, W, H, { x: 200, y: 0 }, { x: 200, y: 400 }), 1, 0.005);
});
ok('IoU drops when the line is off-centre and when the mask is lopsided', () => {
  const m = ellipse(200, 200, 90, 130);
  const off = maskIoU(m, W, H, { x: 215, y: 0 }, { x: 215, y: 400 });
  assert.ok(off < 0.85, 'off-centre ' + off);
  const lop = ellipse(200, 200, 90, 130, 0, 18);
  assert.ok(maskIoU(lop, W, H, { x: 200, y: 0 }, { x: 200, y: 400 }) < 0.93);
});
ok('midline search recovers the axis within 0.5 px (±15 px, 0.5 px steps)', () => {
  const m = ellipse(213.5, 200, 90, 130);
  const r = searchMidline(m, W, H, 205, 60, 340);        // start 8.5 px to the left of the true axis
  near(r.x, 213.5, 0.5, 'midline x'); assert.ok(r.iou > 0.995 && r.iou >= r.start);
  const r2 = searchMidline(m, W, H, 230, 60, 340);       // start 16.5 px away: the search is limited to ±15
  near(r2.x, 215, 0.51, 'clamped to window edge');
});
ok('tilted midline works on a tilted face', () => {
  const m = ellipse(200, 200, 90, 130, 8);               // axis rotated by 8°
  const t = rad(8), A = { x: 200 - Math.sin(t) * -130, y: 70 }, B = { x: 200 + Math.sin(t) * -130, y: 330 };
  // axis direction of the rotated ellipse's long side: (−sin t, cos t) from the centre
  const top = { x: 200 + 130 * Math.sin(t), y: 200 - 130 * Math.cos(t) }, bot = { x: 200 - 130 * Math.sin(t), y: 200 + 130 * Math.cos(t) };
  const tilted = maskIoU(m, W, H, top, bot), vertical = maskIoU(m, W, H, { x: 200, y: 70 }, { x: 200, y: 330 });
  near(tilted, 1, 0.01); assert.ok(vertical < tilted);
  void A; void B;
});
ok('total = 0.6 * mask + 0.4 * pins, contour mixes both', () => {
  const pinRes = scorePins([
    { id: 'pupil', region: 'eyes', l: { x: 140, y: 100 }, r: { x: 260, y: 100 } },
    { id: 'cheekbone', region: 'contour', l: { x: 100, y: 200 }, r: { x: 300, y: 200 } },
  ], { x: 200, y: 0 }, { x: 200, y: 400 });
  const c = combine(pinRes, 0.9);
  near(c.total, 0.6 * 90 + 0.4 * 100, 1e-9); near(c.regions.contour, 0.6 * 90 + 0.4 * 100, 1e-9);
  near(combine(pinRes, null).total, 100, 1e-9);
  assert.equal([95, 85, 75, 60, 20].map(tierOf).join(), '0,1,2,3,4');
});

console.log(`\n${n} checks passed`);
