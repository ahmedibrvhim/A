import assert from 'node:assert/strict';
import { compareContours, guidedFilter, regionConfidence } from './contour.js';

const run = (s, bulge = 0, tilt = 0, hole = false) => {
  const W = 300 * s, H = 300 * s, mask = new Uint8Array(W * H), valid = new Uint8Array(W * H).fill(1), k = Math.tan(tilt);
  for (let y = 40 * s; y < 280 * s; y++) for (let x = 0; x < W; x++) {
    const d = x + 0.5 - (150 * s + k * (y + 0.5 - 150 * s)), half = 90 * s + (d > 0 && y > 200 * s && y < 240 * s ? bulge * s : 0);
    if (Math.abs(d) * Math.cos(tilt) < half) mask[y * W + x] = 1;
  }
  if (hole) for (let y = 150 * s; y < 260 * s; y++) for (let x = 200 * s; x < W; x++) valid[y * W + x] = 0;
  return compareContours(mask, valid, W, H, { A: { x: (150 - 110 * k) * s, y: 40 * s }, B: { x: (150 + 130 * k) * s, y: 280 * s } }, 100 * s, 270 * s, 100 * s);
};
for (const s of [1, 2]) assert.ok(run(s).jaw.deviation < 0.015, 'symmetric');
assert.ok(run(1, 0, 0.1).jaw.deviation < 0.03, 'rotated');
assert.ok(Math.abs(run(1, 20).jaw.width - run(2, 20).jaw.width) < 0.02, 'scale invariant');
assert.ok(run(1, 20).jaw.deviation > 0.04, 'asymmetric contour');
assert.equal(run(1, 0, 0, true).jaw.deviation, null, 'uncertain boundary is not measured');
const flat = guidedFilter(new Float32Array(400).fill(0.5), new Float32Array(400).fill(1), 20, 20);
assert.ok(flat.every((v) => Math.abs(v - 1) < 1e-3));

// irregular missing rows, partial segmentation, curvature, region rules
const gaps = (drop, bow = 0) => {
  const W = 300, H = 300, mask = new Uint8Array(W * H), valid = new Uint8Array(W * H).fill(1);
  for (let y = 40; y < 290; y++) for (let x = 0; x < W; x++) {
    const d = x + 0.5 - 150, half = 90 - (d > 0 ? bow * ((y - 219) / 25) ** 2 : 0);
    if (Math.abs(d) < half) mask[y * W + x] = 1;
    if (drop(y)) valid[y * W + x] = 0;
  }
  return compareContours(mask, valid, W, H, { A: { x: 150, y: 40 }, B: { x: 150, y: 280 } }, 100, 270, 100).jaw;
};
const irregular = gaps((y) => y % 7 === 0 || y % 11 === 0);
assert.ok(irregular.coverage < 1 && irregular.coverage > 0.5 && irregular.curvature < 0.05 && irregular.deviation < 0.015);
const curved = gaps(() => false, 8), holed = gaps((y) => y % 9 === 0, 8);
assert.ok(curved.curvature > 0.8 && Math.abs(curved.curvature - holed.curvature) < 0.4, `curvature ${curved.curvature} ${holed.curvature}`);
const split = gaps((y) => y >= 208 && y < 232);
assert.ok(split.longestGap > 8 && split.curvature < 0.05, 'no curvature across a large gap');
assert.equal(gaps((y) => y > 200).deviation, null);
const rel = (id, extra, flags = []) => regionConfidence(extra, flags, { cheeks: { coverage: 1 }, jaw: { coverage: 1 }, chin: { coverage: 1 } }).find((r) => r.id === id).tier;
assert.equal(rel('jaw', [{ id: 'mask', tier: 'poor' }]), 'poor');
assert.equal(rel('eyes', [{ id: 'mask', tier: 'poor' }]), 'good');
for (const id of ['blur', 'turn', 'axis', 'landmarks']) assert.equal(rel('nose', [{ id, tier: 'poor' }]), 'poor');
assert.equal(rel('cheeks', [{ id: 'light', tier: 'moderate' }]), 'moderate');
assert.equal(rel('mouth', [], ['smile']), 'moderate');
console.log('contour checks passed');
