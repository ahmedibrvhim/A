import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PAIRS, REGIONS, reflectPoint } from './math.js';
import { regionalAxes, scoreFace } from './score.js';
import { buildReliability } from './reliability.js';
import { robustMidline } from './reference.js';

const lm = Array.from({ length: 478 }, () => ({ x: 300, y: 250, z: 0 }));
const put = (i, x, y) => { lm[i] = { x, y, z: 0 }; };
PAIRS.forEach((p, n) => { put(p.l, 210 - n, 150 + n * 18); put(p.r, 390 + n, 150 + n * 18); });
[[107, 336, 30], [127, 356, 140], [132, 361, 125]].forEach(([l, r, d], n) => { put(l, 300 - d, 140 + n * 90); put(r, 300 + d, 140 + n * 90); });
put(10, 300, 80); put(152, 300, 420);
const pins = PAIRS.map((p) => ({ id: p.id, region: p.region, enabled: !p.optional, l: { ...lm[p.l] }, r: { ...lm[p.r] } }));
const mid = { A: { x: 300, y: 70 }, B: { x: 300, y: 430 } };
const W = 600, H = 500, mask = new Uint8Array(W * H);
for (let y = 80; y < 430; y++) for (let x = 160; x < 440; x++) mask[y * W + x] = 1;
const a = { lm, width: W, height: H, maskUsable: true, confidenceFilteredMask: mask, validity: new Uint8Array(W * H).fill(1), ipd: 180, ipdOrig: 180, maskConfidence: 0.95, landmarksInMask: 1, pose: { turn: 0, nod: 0, cheekRatio: 1 }, poseReliable: true, rollCheck: { agree: true, diff: 0 } };
const s = { pins, mid, compDefault: false };
const clone = (v) => v.map((p) => ({ ...p, l: { ...p.l }, r: { ...p.r } }));
const bent = (region) => { const v = clone(pins); v.filter((p) => p.region === region).forEach((p) => { p.r.x += 15; p.r.y += 6; }); return v; };
const base = scoreFace(a, s);

for (const region of REGIONS) {
  const out = scoreFace(a, s, { pins: bent(region) });
  assert.deepEqual(out.axisFor(region).A, base.axisFor(region).A, region + ' moved its own axis');
  assert.ok(out.regions[region] < base.regions[region], region + ' asymmetry suppressed');
  assert.ok(out.total < base.total, region + ' must reach the headline');
  // per-pin errors are measured from the regional axis
  for (const q of out.per) { const x = out.axisFor(q.region); assert.deepEqual(q.refl, reflectPoint(q.l, x.A, x.B)); }
}
// identical editor input == scanner; undo restores exactly; exclusion leaves other regions alone
const same = scoreFace(a, s, { pins: clone(pins), mid: { ...mid }, comp: false });
assert.equal(same.total, base.total); assert.deepEqual(same.regions, base.regions);
scoreFace(a, s, { pins: bent('jaw') });
assert.equal(scoreFace(a, s, { pins: clone(pins) }).total, base.total);
const off = clone(pins); off.filter((p) => p.region === 'jaw').forEach((p) => { p.enabled = false; });
const ex = scoreFace(a, s, { pins: off });
assert.equal(ex.regions.jaw, undefined); assert.equal(ex.regions.chin, base.regions.chin);
// hand-moved midline reaches every regional axis
const shifted = { A: { x: 310, y: 70 }, B: { x: 310, y: 430 } };
assert.ok(scoreFace(a, s, { mid: shifted }).total < base.total);
assert.equal(scoreFace({ ...a, lm: null }, s, { iou: null }).total, null, 'no references: no fallback');
assert.equal(regionalAxes([], mid, mid)('eyes'), null);
// reliability refreshes with edits
const rel = (o) => buildReliability({ ...a, canvas: { width: W, height: H, getContext: () => { throw new Error('no pixels in node'); } } }, { lm, mid, mask, valid: a.validity, axisFor: base.axisFor, ...o }).quality;
const tier = (q, id) => q.regions.find((r) => r.id === id).tier;
const auto = rel({});
assert.equal(rel({ mask: new Uint8Array(W * H), maskEdited: true, manual: true }).regions.find((r) => r.id === 'jaw').tier, 'poor');
assert.equal(tier(rel({ mid: shifted, autoMid: mid, manual: true }), 'eyes'), 'poor');
assert.deepEqual(rel({}).regions, auto.regions);
// collective paired shifts raise uncertainty
const u = (ids, dx) => { const v = lm.slice(); ids.forEach((i) => { v[i] = { ...v[i], x: v[i].x + dx }; }); return robustMidline(v, 70, 430).uncertainty; };
for (const ids of [[33, 133, 263, 362, 105, 107, 334, 336], [234, 454, 93, 323, 132, 361]]) assert.ok(u(ids, 12) > u(ids, 0) + 0.01);
// wiring guard (the React component itself is not executed here)
const jsx = fs.readFileSync(new URL('../components/SymmetryEditor.jsx', import.meta.url), 'utf8');
assert.ok(jsx.includes('scoreFace(analysis, session') && !jsx.includes('scorePins('));
// excluding ONE eye pin removes its pair from the detailed eye score and the headline
const odd = clone(pins); odd.find((p) => p.id === 'eye_inner').r.y += 25;
const withIt = scoreFace(a, s, { pins: odd }); odd.find((p) => p.id === 'eye_inner').enabled = false;
const without = scoreFace(a, s, { pins: odd });
assert.ok(without.regions.eyes > withIt.regions.eyes && without.total > withIt.total);
console.log('regional checks passed');
