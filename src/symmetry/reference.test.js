import assert from 'node:assert/strict';
import { robustMidline } from './reference.js';
import { poseFromAngles, scoreEyes, scoreMouth, scoreNose, scorePins } from './math.js';
import { evaluate } from '../../scripts/evaluate.mjs';

const face = (s = 1) => {
  const lm = [];
  [[33, 263, 90, 200], [133, 362, 40, 200], [107, 336, 30, 170], [105, 334, 60, 160], [127, 356, 140, 200], [234, 454, 140, 240], [93, 323, 135, 280], [132, 361, 125, 320]]
    .forEach(([l, r, dx, y]) => { lm[l] = { x: (300 - dx) * s, y: y * s }; lm[r] = { x: (300 + dx) * s, y: y * s }; });
  [[10, 80], [168, 195], [6, 220], [1, 290], [152, 420]].forEach(([i, y]) => { lm[i] = { x: 300 * s, y: y * s }; });
  return lm;
};
const off = (m, s = 1) => Math.max(Math.abs(m.A.x - 300 * s), Math.abs(m.B.x - 300 * s));
for (const s of [0.5, 1, 3]) assert.ok(off(robustMidline(face(s), 80 * s, 420 * s), s) < 1e-6);
let lm = face(); lm[1].x += 30; lm[152].x += 30;
assert.ok(off(robustMidline(lm, 80, 420)) < 1e-6, 'nose/chin must not move the axis');
lm = face(); lm[454].x += 30;
let m = robustMidline(lm, 80, 420);
assert.ok(off(m) < 1.5 && m.outliers.includes('234-454'), 'displaced cheek is rejected');
lm = face(); delete lm[105]; delete lm[10];
assert.ok(off(robustMidline(lm, 80, 420)) < 1e-6, 'missing landmarks');

const pin = (id, l, r) => ({ id, region: 'eyes', l: { x: l, y: 0 }, r: { x: r, y: 0 } });
const A = { x: 0, y: -1 }, B = { x: 0, y: 1 };
assert.equal(scorePins([pin('eye_outer', -90, 90), pin('pupil', -60, 60)], A, B).S, 180);
assert.equal(poseFromAngles({ pitch: 0, yaw: 0 }, 1.5).level, 'ok');
assert.equal(poseFromAngles({ pitch: 6, yaw: 0 }, 1.5).level, 'warn');

// region independence: deform the measured feature, its axis must not move and its error must rise
const full = () => { const p = face(); for (let i = 0; i < 478; i++) p[i] ||= { x: 300, y: 300 }; return p; };
for (const [score, ids, region] of [[scoreNose, [6, 197, 195, 5, 1, 2, 94, 168], 'nose'], [scoreMouth, [0, 13, 14, 17], 'mouth'], [scoreEyes, [33, 133], 'eyes']]) {
  const a = full(), b = full();
  ids.forEach((i) => { b[i] = { x: b[i].x + 15, y: b[i].y + (region === 'eyes' ? 10 : 0) }; });
  const x = score(a, 80, 420, 180), y = score(b, 80, 420, 180);
  assert.ok(Math.abs(x.axis.A.x - y.axis.A.x) < 1e-6 && Math.abs(x.axis.B.x - y.axis.B.x) < 1e-6, region + ' axis moved');
  assert.ok(y.err > x.err, region + ' asymmetry erased');
  assert.ok(Number.isFinite(y.uncertainty));
}
lm = face(); lm[152].x += 40;
assert.ok(off(robustMidline(lm, 80, 420, 'chin')) < 1e-6);
assert.equal(scoreNose([], 0, 1, 1).score, null, 'no fallback axis');
const moved = (ids, dx, dy = 0) => { const p = face(); ids.forEach((i) => { p[i] = { x: p[i].x + dx, y: p[i].y + dy }; }); return robustMidline(p, 80, 420); };
assert.ok(off(moved([454, 323], 20)) < 3, 'two displaced cheek points');
assert.ok(off(moved([33, 133], 0, 12)) < 1e-6, 'uneven eye height');
assert.ok(off(moved([105, 107], -8, 8)) < 2, 'uneven brow');
const upper = moved([33, 133, 263, 362, 105, 107, 334, 336], 14);
assert.ok(Math.abs(upper.A.x - 300) < 14 && upper.uncertainty > 0.01, 'upper-face shift: not fully absorbed, and flagged');
for (const [sx, sy] of [[0.7, 1], [1.4, 1], [1, 1.5]]) {
  const p = face(); p.forEach((q) => { if (q) { q.x *= sx; q.y *= sy; } });
  assert.ok(off(robustMidline(p, 80 * sy, 420 * sy), sx) < 1e-6, 'proportions');
}
const data = [['frontal', 80], ['frontal', 82], ['light:left', 75]].map(([condition, score]) => ({ subject: 's', condition, score, manual: { 33: [100, 100], 263: [200, 100] }, auto: { 33: [101, 100], 263: [203, 100] }, manualJaw: [[0, 0], [10, 0]], autoJaw: [[0, 2], [10, 2]] }));
const ev = evaluate(data);
assert.ok(Math.abs(ev.landmarkError.median - 0.02) < 1e-9 && ev.landmarkError.p95 <= 0.03 + 1e-9);
assert.ok(Math.abs(ev.jawChamfer - 0.02) < 0.002);
assert.equal(ev.sensitivity['s | light:left'].scoreChange, -6);
console.log('reference checks passed');
