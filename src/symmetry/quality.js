/*
  Photo / pose quality gate: Good | Moderate | Poor.
  It is reported SEPARATELY from the symmetry score: the score says how symmetric the photo is, the quality says how much to trust it.
  Pure functions + one canvas read (lightingBalance).
*/
const RANK = { good: 0, moderate: 1, poor: 2 };
const NAME = ['good', 'moderate', 'poor'];
const worse = (a, b) => (RANK[a] >= RANK[b] ? a : b);
const band = (v, goodMax, modMax) => (v <= goodMax ? 'good' : v <= modMax ? 'moderate' : 'poor');

/*
  Lighting unevenness: mean luminance of the face-mask pixels on each side of the (anatomical) midline.
  unevenness = |L - R| / max(L, R)   0 = perfectly even, 1 = one side black. `brighter` = which side of the PHOTO is brighter.
*/
export function lightingBalance(canvas, mask, A, B) {
  const W = canvas.width, H = canvas.height;
  let data;
  try { data = canvas.getContext('2d').getImageData(0, 0, W, H).data; } catch (e) { return { unevenness: null, brighter: null }; }
  let a = A, b = B; if (b.y < a.y) { a = B; b = A; }
  const dx = b.x - a.x, dy = b.y - a.y;
  let sl = 0, nl = 0, sr = 0, nr = 0;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const p = y * W + x; if (!mask[p]) continue;
    const side = dx * (y + 0.5 - a.y) - dy * (x + 0.5 - a.x);        // >0 : image-left of a top->bottom line (see maskSymmetry)
    const lum = 0.2126 * data[p * 4] + 0.7152 * data[p * 4 + 1] + 0.0722 * data[p * 4 + 2];
    if (side < 0) { sl += lum; nl++; } else { sr += lum; nr++; }
  }
  if (nl < 50 || nr < 50) return { unevenness: null, brighter: null };
  const L = sl / nl, R = sr / nr, m = Math.max(L, R, 1);
  return { unevenness: Math.abs(L - R) / m, brighter: L > R ? 'left' : 'right' };
}

/*
  in: {
    pose           analysis.pose  ({turn, nod, cheekRatio, turnDir, nodDir})
    rollCheck      { agree, diff }          poseReliable  bool
    ipdOrig        inter-pupillary distance in ORIGINAL photo pixels
    maskUsable, maskConfidence (0..1), landmarksInMask (0..1)
    lighting       { unevenness, brighter }
    drift          mean landmark drift after the image transform, as a fraction of the IPD (null when unknown)
  }
  out: { tier, factors: [{ id, tier, value }], tips: [{ key, level, params }] }
*/
export function assessQuality(i) {
  const f = [];
  const add = (id, tier, value) => f.push({ id, tier, value });
  add('roll', i.rollCheck.agree ? 'good' : 'poor', i.rollCheck.diff);
  // The 3D head-turn angle comes from the face-mesh matrix and does not care whether the face itself is asymmetric. The cheek/nose ratio does:
  // a crooked nose or uneven jaw moves the nose off-centre even when the head faces the camera. So the ratio only counts when the angle
  // agrees (>= 3 deg) or when the angle is not trustworthy.
  const cheekTier = i.pose.cheekRatio > 1.25 ? 'poor' : i.pose.cheekRatio > 1.12 ? 'moderate' : 'good';
  const cheekCounts = i.poseReliable === false || Math.abs(i.pose.turn) >= 3;
  const angleTier = band(Math.abs(i.pose.turn), 5, 12);
  const turnTier = cheekCounts ? worse(angleTier, cheekTier) : angleTier;
  add('turn', turnTier, Math.abs(i.pose.turn));
  add('nod', band(Math.abs(i.pose.nod), 5, 12), Math.abs(i.pose.nod));
  add('mask', !i.maskUsable ? 'poor' : i.maskConfidence >= 0.85 ? 'good' : i.maskConfidence >= 0.7 ? 'moderate' : 'poor', i.maskUsable ? i.maskConfidence : 0);
  add('landmarks', i.landmarksInMask >= 0.9 ? 'good' : i.landmarksInMask >= 0.7 ? 'moderate' : 'poor', i.landmarksInMask);
  add('res', i.ipdOrig >= 120 ? 'good' : i.ipdOrig >= 70 ? 'moderate' : 'poor', i.ipdOrig);
  if (i.lighting && i.lighting.unevenness != null) add('light', band(i.lighting.unevenness, 0.15, 0.3), i.lighting.unevenness);
  if (i.drift != null) add('drift', band(i.drift, 0.02, 0.05), i.drift);
  if (i.axisUncertainty != null) add('axis', band(i.axisUncertainty, 0.02, 0.04), i.axisUncertainty);
  if (i.expression) add('expr', i.expression.flags.length ? 'moderate' : 'good', i.expression.flags.length);
  if (i.sharp != null) add('blur', i.sharp >= 40 ? 'good' : i.sharp >= 15 ? 'moderate' : 'poor', i.sharp);
  let tier = 'good';
  for (const x of f) tier = worse(tier, x.tier);

  const tips = [];
  const tip = (key, level, params) => tips.push({ key, level, params });
  for (const x of f) {
    if (x.tier === 'good') continue;
    if (x.id === 'roll') tip('sym.tip.roll', x.tier, { d: x.value == null ? '?' : x.value.toFixed(1) });
    if (x.id === 'turn') tip('sym.warn.turn.' + (i.pose.turnDir || 'any'), x.tier);
    if (x.id === 'nod') tip('sym.warn.nod.' + (i.pose.nodDir || 'down'), x.tier);
    if (x.id === 'mask' || x.id === 'landmarks') tip('sym.tip.mask', x.tier);
    if (x.id === 'res') tip('sym.tip.res', x.tier);
    if (x.id === 'light') tip('sym.tip.light.' + i.lighting.brighter, x.tier);
    if (x.id === 'axis') tip('sym.tip.axis', x.tier);
    if (x.id === 'expr') tip('sym.tip.expr', x.tier);
    if (x.id === 'blur') tip('sym.tip.blur', x.tier);
    if (x.id === 'drift') tip('sym.tip.drift', x.tier);
  }
  return { tier, tierRank: RANK[tier], factors: f, tips: tips.filter((t, k) => tips.findIndex((u) => u.key === t.key) === k) };
}

export const QUALITY_TIERS = NAME;
