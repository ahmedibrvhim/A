import assert from 'node:assert/strict';
import fs from 'node:fs';
import { humanCheck } from './human.js';
const ok = (n, f) => { try { f(); console.log('  ✓', n); } catch (e) { console.log('  ✗', n); throw e; } };
const real = JSON.parse(fs.readFileSync(new URL('./fixtures/real-face-landmarks.json', import.meta.url))).lm;
ok('a real face (468-point mesh of a photo) passes', () => { const r = humanCheck(real, 321, 440); assert.ok(r.human, JSON.stringify(r.checks)); });
ok('two faces -> MULTI', () => assert.equal(humanCheck(real, 321, 440, { faces: 2 }).reason, 'MULTI'));
ok('tiny face -> SMALL', () => assert.equal(humanCheck(real, 4000, 6000).reason, 'SMALL'));
ok('cartoon-like proportions (huge eyes, tiny mouth, round face) -> NOT_HUMAN', () => {
  const lm = real.map((p) => ({ ...p })); const cx = lm[168].x, cy = lm[168].y;
  for (const i of [33, 133, 159, 145, 263, 362, 386, 374]) { lm[i].x = cx + (lm[i].x - cx) * 1.5; }
  for (const i of [61, 291]) { lm[i].x = lm[1].x + (lm[i].x - lm[1].x) * 0.4; }
  assert.equal(humanCheck(lm, 321, 440).reason, 'NOT_HUMAN');
});
ok('face-skin missing under the landmarks -> NOT_HUMAN', () => assert.equal(humanCheck(real, 321, 440, { maskUsable: true, landmarksInMask: 0.1 }).reason, 'NOT_HUMAN'));
console.log('human checks passed');
