// Robust reference axis x = a + b*y. Nose tip, philtrum, mouth and chin are measured AGAINST it, so they never define it.
const PAIRS = [[33, 263], [133, 362], [107, 336], [105, 334], [127, 356], [234, 454], [93, 323], [132, 361]];
const CENTRE = [10];          // forehead only: no nose (6, 168, ...), mouth or chin point may define the axis
// landmarks a measured region must NOT contribute to its own reference
export const AXIS_EXCLUDE = { eyes: [33, 263, 133, 362], brows: [107, 336, 105, 334], cheeks: [234, 454, 93, 323], jaw: [93, 323, 132, 361], nose: [], mouth: [], chin: [] };
const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);

function line(pts, w) {
  let sw = 0, mx = 0, my = 0, sxy = 0, syy = 0;
  pts.forEach((p, i) => { sw += w[i]; mx += w[i] * p.x; my += w[i] * p.y; });
  mx /= sw; my /= sw;
  pts.forEach((p, i) => { sxy += w[i] * (p.y - my) * (p.x - mx); syy += w[i] * (p.y - my) ** 2; });
  const lim = Math.tan(15 * Math.PI / 180), b = Math.max(-lim, Math.min(lim, syy > 1e-9 ? sxy / syy : 0));
  return (y) => mx + b * (y - my);
}

export function robustMidline(lm, yTop, yBot, region) {
  const skip = new Set(AXIS_EXCLUDE[region] || []);
  const mids = PAIRS.filter(([l, r]) => !skip.has(l) && !skip.has(r) && ok(lm[l]) && ok(lm[r])).map(([l, r]) => ({ x: (lm[l].x + lm[r].x) / 2, y: (lm[l].y + lm[r].y) / 2, id: `${l}-${r}` }));
  const pts = [...mids, ...CENTRE.filter((i) => ok(lm[i])).map((i) => ({ x: lm[i].x, y: lm[i].y, id: String(i) }))];
  if (pts.length < 3) return null;
  const eyes = ok(lm[33]) && ok(lm[263]) ? Math.hypot(lm[33].x - lm[263].x, lm[33].y - lm[263].y) : Math.abs(yBot - yTop) / 2;
  const S = Math.max(1, eyes);
  let w = pts.map(() => 1), f = line(pts, w), res = [];
  for (let k = 0; k < 8; k++) {
    res = pts.map((p) => p.x - f(p.y));
    const c = 4.685 * Math.max(1.4826 * median(res.map(Math.abs)), 0.006 * S);      // Tukey biweight
    w = res.map((r) => (Math.abs(r) < c ? (1 - (r / c) ** 2) ** 2 : 0));
    if (w.filter((v) => v > 0).length < 3) { w = pts.map(() => 1); break; }
    f = line(pts, w);
  }
  res = pts.map((p) => p.x - f(p.y));
  const sw = w.reduce((s, v) => s + v, 0), rms = Math.sqrt(res.reduce((s, r, i) => s + w[i] * r * r, 0) / sw);
  // alternatives: plain least squares, upper half only, lower half only
  const byY = [...pts].sort((p, q) => p.y - q.y), h = Math.ceil(byY.length / 2);
  const alts = [pts, byY.slice(0, h), byY.slice(-h)].map((g) => line(g, g.map(() => 1)));
  const gap = median(alts.map((g) => Math.max(Math.abs(g(yTop) - f(yTop)), Math.abs(g(yBot) - f(yBot)))));
  // independent groups that disagree (even when the fit rejected one) mean the midline is ambiguous
  const groups = [['33-263', '133-362'], ['107-336', '105-334'], ['127-356', '234-454', '93-323', '132-361']]
    .map((g) => res.filter((_, i) => g.includes(pts[i].id))).filter((g) => g.length).map((g) => g.reduce((s, v) => s + v, 0) / g.length);
  const spread = groups.length > 1 ? Math.max(...groups) - Math.min(...groups) : 0;
  return {
    A: { x: f(yTop), y: yTop }, B: { x: f(yBot), y: yBot },
    uncertainty: Math.hypot(rms / Math.sqrt(sw), gap, spread / 2) / S,          // fraction of outer-eye distance (heuristic)
    outliers: pts.filter((_, i) => w[i] < 0.2).map((p) => p.id),
  };
}

// Heuristic expression cues. They cannot tell an expression from anatomy, so they only warn.
export function expressionCues(lm, blend = {}) {
  const d = (a, b) => Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y);
  const eyeL = d(159, 145) / Math.max(1, d(33, 133)), eyeR = d(386, 374) / Math.max(1, d(263, 362));
  const mouth = d(13, 14) / Math.max(1, d(33, 263));
  const flags = [];
  if (Math.min(eyeL, eyeR) < 0.18) flags.push('eyes');
  if (mouth > 0.08) flags.push('mouth');
  const both = (n) => ((blend[n + 'Left'] || 0) + (blend[n + 'Right'] || 0)) / 2;
  if (both('mouthSmile') > 0.4) flags.push('smile');
  if (Math.max(blend.browInnerUp || 0, both('browOuterUp')) > 0.4) flags.push('brows');
  if (both('eyeSquint') > 0.6 && !flags.includes('eyes')) flags.push('eyes');
  return { eyeL, eyeR, mouth, flags };
}
