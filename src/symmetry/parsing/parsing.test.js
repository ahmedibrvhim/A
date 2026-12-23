import assert from 'node:assert/strict';
import { MODEL_CLASSES, MODEL_TO_PART, NC, P } from './classes.js';
import { addSoftmax, faceCrop, quantize, toTensor } from './tensor.js';
import { components, faceMaskFrom, labelMaps, refineLabels, sideOf } from './masks.js';
import { analyzeNose } from './nose.js';
import { analyzeFeatures } from './metrics.js';
import { combineFeatures, FEATURE_WEIGHTS, LANDMARK_RELIABILITY } from './scoring.js';
import { CX, H, IPD, W, syntheticFace } from './synthetic.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('  ✓ ' + name); };
const nose = (o) => analyzeNose(syntheticFace(o));
const gauss = (t, m, s) => Math.exp(-(((t - m) / s) ** 2));

test('class table: 19 model channels, left/right pairs merge to one part', () => {
  assert.equal(MODEL_CLASSES.length, NC); assert.equal(MODEL_TO_PART.length, NC);
  for (const [a, b] of [['l_eye', 'r_eye'], ['l_brow', 'r_brow'], ['l_ear', 'r_ear']]) assert.equal(MODEL_TO_PART[MODEL_CLASSES.indexOf(a)], MODEL_TO_PART[MODEL_CLASSES.indexOf(b)]);
  assert.equal(MODEL_TO_PART[MODEL_CLASSES.indexOf('nose')], P.nose); assert.equal(MODEL_TO_PART[MODEL_CLASSES.indexOf('mouth')], P.inner);
});
test('tensor: NCHW, normalised, mirrored pass flips columns', () => {
  const rgba = new Uint8ClampedArray(2 * 2 * 4); rgba[0] = 255;
  const a = toTensor(rgba, false, 2), b = toTensor(rgba, true, 2);
  assert.ok(Math.abs(a[0] - (1 - 0.485) / 0.229) < 1e-6); assert.equal(a[0], b[1]);
});
test('probabilities: softmax sums to 1; a mirrored pass is flipped back and its l/r channels swapped', () => {
  const logits = new Float32Array(NC * 4); logits[2 * 4 + 0] = 9;                    // l_brow at (0,0)
  const acc = addSoftmax(new Float32Array(NC * 4), logits, 1, true, 2);
  assert.ok(acc[3 * 4 + 1] > 0.99);                                                   // r_brow at (1,0)
  let sum = 0; for (let c = 0; c < NC; c++) sum += acc[c * 4]; assert.ok(Math.abs(sum - 1) < 1e-5);
  assert.equal(quantize(acc)[3 * 4 + 1], Math.round(acc[3 * 4 + 1] * 255));
});
test('mask coordinates: a blob in the model grid lands at the matching photo position', () => {
  const size = 8, probs = new Uint8Array(NC * size * size); probs.fill(255, 0, size * size);
  const at = 2 * size + 5; probs[at] = 0; probs[10 * size * size + at] = 255;          // nose at cell (5, 2)
  const { labels } = labelMaps(probs, { left: 10, top: 20, side: 80 }, 120, 120, size);
  const c = components(120, 120, (i) => labels[i] === P.nose)[0];
  assert.ok(Math.abs(c.cx + 0.5 - 65) <= 1 && Math.abs(c.cy + 0.5 - 45) <= 1, `${c.cx},${c.cy}`);
  assert.equal(labels[0], P.bg);
  const crop = faceCrop([{ x: 100, y: 100 }, { x: 200, y: 250 }]); assert.ok(crop.side > 150 && Math.abs(crop.left + crop.side / 2 - 150) < 1e-9);
});
test('clean-up removes a stray blob and keeps eye openings, nostrils and the mouth cavity', () => {
  const f = syntheticFace();
  for (let y = 236; y < 240; y++) for (let x = 100; x < 104; x++) f.labels[y * W + x] = P.nose;    // noise
  for (let y = 333; y < 338; y++) for (let x = 185; x < 215; x++) f.labels[y * W + x] = P.inner;    // open mouth
  const out = refineLabels(f.labels, W, H);
  assert.equal(out[237 * W + 101], P.skin);
  assert.equal(out[200 * W + 140], P.eye); assert.equal(out[335 * W + CX], P.inner);
  assert.equal(components(W, H, (i) => out[i] === P.eye).length, 2);
  const face = faceMaskFrom(out); assert.equal(face[200 * W + 140], 1); assert.equal(face[470 * W + CX], 0);
});
test('clean-up never moves a boundary: asymmetry survives it', () => {
  const f = syntheticFace({ eyeScaleR: 0.75, bend: (t) => 0.1 * gauss(t, 0.5, 0.2) });
  const out = refineLabels(f.labels, W, H); let changed = 0;
  for (let i = 0; i < out.length; i++) if (out[i] !== f.labels[i]) changed++;
  assert.equal(changed, 0);
});
test('sides come from the midline, not from the class index', () => {
  const mid = { A: { x: 100, y: 0 }, B: { x: 100, y: 200 } };
  assert.equal(sideOf(mid, 60, 50), 'L'); assert.equal(sideOf(mid, 140, 50), 'R');
});
test('nose: full-length centreline from root to tip', () => {
  const r = nose();
  assert.ok(r.available); assert.ok(r.points[0].y <= 191 && r.points.at(-1).y >= 279); assert.ok(r.points.length >= 25);
  assert.ok(r.shape.maxBow < 0.02 && Math.abs(r.shape.shift) < 0.015); assert.equal(r.shape.curve, 'straight'); assert.ok(!r.shape.shifted && !r.shape.angled);
  assert.ok(r.nostrils, 'nostrils found'); assert.ok(r.score > 90);
});
test('nose: straight but shifted is not called curved', () => {
  const r = nose({ bend: () => 0.08 });
  assert.equal(r.shape.curve, 'straight'); assert.ok(r.shape.shifted); assert.ok(Math.abs(r.shape.shift - 0.08) < 0.02);
});
test('nose: C-shaped but centred ends is curved, not laterally deviated at the tip', () => {
  const r = nose({ bend: (t) => 0.1 * Math.sin(Math.PI * t) });
  assert.equal(r.shape.curve, 'c'); assert.ok(!r.shape.angled); assert.ok(Math.abs(r.shape.tip) < 0.035);
});
test('nose: S-shaped deviation', () => { assert.equal(nose({ bend: (t) => 0.09 * Math.sin(2 * Math.PI * t) }).shape.curve, 's'); });
test('nose: crooked bridge is found although tip and nostrils are symmetric', () => {
  const r = nose({ bend: (t) => 0.11 * gauss(t, 0.45, 0.18) });
  assert.equal(r.shape.curve, 'c'); assert.ok(Math.abs(r.shape.tip) < 0.025); assert.ok(r.score < nose().score - 20);
});
test('nose: straight upper bridge with deviated lower bridge; deviated tip', () => {
  const r = nose({ bend: (t) => (t < 0.5 ? 0 : 0.2 * (t - 0.5)) });
  assert.ok(r.shape.lowerDeviated, 'lower'); assert.ok(r.shape.tipDeviated, 'tip');
});
test('nose: upper bridge outside the mask is measured from shading and labelled as derived', () => {
  const r = nose({ maskFromT: 0.4, bend: (t) => 0.1 * gauss(t, 0.2, 0.16) });
  const derived = r.points.filter((p) => p.source === 'image');
  assert.ok(derived.length >= 8); assert.ok(r.shape.upper > 0.02, 'upper ' + r.shape.upper);
});
test('features: a symmetric face scores high everywhere, each with its own measurements', () => {
  const f = analyzeFeatures(syntheticFace());
  for (const id of ['eyes', 'brows', 'mouth', 'nose', 'jaw']) { assert.ok(f[id].available, id + ' ' + f[id].reason); assert.ok(f[id].score > 85, id + ' ' + f[id].score); }
  assert.ok(f.eyes.items.some((i) => i.id === 'upperLid') && f.brows.items.some((i) => i.id === 'curvature') && f.mouth.items.some((i) => i.id === 'cupidBow'));
});
test('features: one smaller eye, one dropped mouth corner and a shifted chin each lower their own score only', () => {
  const base = analyzeFeatures(syntheticFace());
  const eye = analyzeFeatures(syntheticFace({ eyeScaleR: 0.72 })), mouth = analyzeFeatures(syntheticFace({ cornerDropR: 0.08 })), chin = analyzeFeatures(syntheticFace({ chinShift: 0.12 }));
  assert.ok(eye.eyes.score < base.eyes.score - 20); assert.ok(Math.abs(eye.mouth.score - base.mouth.score) < 2);
  assert.ok(mouth.mouth.score < base.mouth.score - 14, `${mouth.mouth.score}`); assert.ok(Math.abs(mouth.eyes.score - base.eyes.score) < 2); assert.ok(Math.abs(mouth.chin.score - base.chin.score) < 3, `chin ${mouth.chin.score}`);
  assert.ok(chin.chin.score < base.chin.score - 20, `${chin.chin.score} ${base.chin.score}`);
});
test('confidence: head turn, glasses and hidden contour lower it or make the feature unavailable', () => {
  const turned = analyzeFeatures({ ...syntheticFace(), pose: { turn: 18, nod: 0 } });
  assert.ok(!turned.eyes.available && !turned.nose.available);
  const g = syntheticFace(); g.labels[210 * W + 140] = P.glasses;
  assert.ok(analyzeFeatures(g).eyes.confidence < analyzeFeatures(syntheticFace()).eyes.confidence);
  const h = syntheticFace(); for (let i = 0; i < h.labels.length; i++) if (h.labels[i] === P.bg) h.labels[i] = P.hair;
  const f = analyzeFeatures(h); assert.equal(f.jaw.available, false); assert.equal(f.jaw.reason, 'contourHidden');
});
test('scoring: weights sum to 1; unavailable parts are not estimated and count for less', () => {
  assert.ok(Math.abs(Object.values(FEATURE_WEIGHTS).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const c = combineFeatures({ eyes: 90, nose: 50 }, { eyes: { available: true, score: 70, confidence: 1 }, nose: { available: false, confidence: 0.1 } });
  assert.equal(c.detail.nose.basis, 'landmarks'); assert.equal(c.regions.nose, 50); assert.equal(c.detail.nose.reliability, LANDMARK_RELIABILITY);
  assert.ok(Math.abs(c.regions.eyes - 78) < 1e-9);
  const want = (0.2 * 1 * 78 + 0.22 * 0.35 * 50) / (0.2 + 0.22 * 0.35); assert.ok(Math.abs(c.total - want) < 1e-9);
  assert.equal(c.reliabilityTier, 'low'); assert.equal(combineFeatures({}, {}).total, null);
});
test('manual edit changes only the affected feature', () => {
  const f = syntheticFace(), before = analyzeFeatures(f), edited = Uint8Array.from(f.labels);
  for (let y = 186; y < 200; y++) for (let x = 230; x < 292; x++) if (edited[y * W + x] === P.eye) edited[y * W + x] = P.skin;   // erase half of one eye
  const after = analyzeFeatures({ ...f, labels: edited });
  assert.ok(after.eyes.score < before.eyes.score - 10); assert.ok(Math.abs(after.mouth.score - before.mouth.score) < 1e-9);
});
console.log(`\n${n} parsing checks passed`);
