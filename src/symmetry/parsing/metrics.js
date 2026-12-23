/*
  Feature-level measurements from the anatomical label map. Pure functions.
  Every feature has its own geometry; nothing here is a generic mask overlap. Lengths are in IPD units, differences are |left - right|
  after reflecting about the nose-free face axis. 'left' / 'right' are IMAGE sides.
  Returns { id: { available, reason?, error, score, items: [{id, left, right, diff}], confidence, factors } }.
*/
import { P } from './classes.js';
import { analyzeNose } from './nose.js';
import { components, signedOffset } from './masks.js';

export const FEATURE_K = { eyes: 7, brows: 6, mouth: 7, cheeks: 7, jaw: 6, chin: 7 };
export const MIN_CONFIDENCE = 0.35;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const rel = (a, b) => Math.abs(a - b) / Math.max(1e-6, (Math.abs(a) + Math.abs(b)) / 2);
const item = (id, left, right, diff) => ({ id, left, right, diff });

// column profile of a blob: for k samples from the OUTER end to the INNER end (so left and right correspond): top, bottom (IPD units)
function profile(blob, W, ipd, outerIsLeft, k = 12) {
  const cols = new Map();
  for (const p of blob.px) { const x = p % W, y = (p / W) | 0, c = cols.get(x); if (!c) cols.set(x, [y, y + 1]); else { c[0] = Math.min(c[0], y); c[1] = Math.max(c[1], y + 1); } }
  const xs = [...cols.keys()].sort((a, b) => a - b), x0 = xs[0], x1 = xs[xs.length - 1] + 1;
  const out = [];
  for (let i = 0; i < k; i++) {
    const f = (i + 0.5) / k, x = Math.floor(x0 + (outerIsLeft ? f : 1 - f) * (x1 - x0));
    const c = cols.get(x) || cols.get(xs.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), xs[0]));
    out.push({ top: c[0] / ipd, bottom: c[1] / ipd });
  }
  const end = (x) => { const c = cols.get(x); return { x, y: (c[0] + c[1]) / 2 }; };
  return { samples: out, width: (x1 - x0) / ipd, x0, x1, area: blob.size / (ipd * ipd), outer: end(outerIsLeft ? x0 : x1 - 1), inner: end(outerIsLeft ? x1 - 1 : x0) };
}

// the two main blobs of a paired class, one on each side of the axis
function pair(labels, W, H, cls, axis) {
  const comps = components(W, H, (i) => labels[i] === cls);
  const side = (c) => signedOffset(axis, c.cx + 0.5, c.cy + 0.5) < 0;
  return { L: comps.find(side) || null, R: comps.find((c) => !side(c)) || null };
}

const lmPolyCentroid = (lm, ids) => ({ x: mean(ids.map((i) => lm[i].x)), y: mean(ids.map((i) => lm[i].y)) });

function blobStats(blobs, conf, W) {
  let s = 0, n = 0, weak = 0, edge = 0;
  for (const b of blobs) {
    const set = new Set(b.px);
    for (const p of b.px) {
      s += conf[p] / 255; n++;
      if (!set.has(p - 1) || !set.has(p + 1) || !set.has(p - W) || !set.has(p + W)) { edge++; if (conf[p] < 180) weak++; }
    }
  }
  return { prob: n ? s / n : 0, boundary: edge ? 1 - weak / edge : 0 };
}

/*
  Confidence = sqrt(geometric mean x weakest) of independent factors (0..1). It says how much to trust the measurement, NOT how symmetric the face is.
  agreement: segmentation centroid vs landmark centroid (they may disagree; disagreement lowers trust, it never moves the mask).
*/
function confidenceOf(f) {
  const v = Object.values(f);
  // geometric mean pulled towards the weakest factor, so one bad condition (head turned, edge hidden) cannot be averaged away
  return !v.length || v.some((x) => x <= 0) ? 0 : Math.sqrt(Math.exp(mean(v.map(Math.log))) * Math.min(...v));
}
export function captureFactors({ pose, ipd, lighting }) {
  const turn = Math.abs((pose && pose.turn) || 0), nod = Math.abs((pose && pose.nod) || 0);
  return {
    pose: clamp(1 - Math.max(0, turn - 4) / 14, 0.05, 1) * clamp(1 - Math.max(0, nod - 6) / 24, 0.3, 1),
    resolution: clamp(ipd / 110, 0.15, 1),
    lighting: lighting && lighting.unevenness != null ? clamp(1 - Math.max(0, lighting.unevenness - 0.1) * 2, 0.25, 1) : 1,
  };
}

const finish = (id, items, errParts, factors) => {
  const error = errParts.reduce((s, p) => s + p[0] * p[1], 0) / errParts.reduce((s, p) => s + p[0], 0);
  const confidence = confidenceOf(factors);
  return { available: confidence >= MIN_CONFIDENCE, reason: confidence >= MIN_CONFIDENCE ? null : 'lowConfidence', error, score: 100 * Math.exp(-FEATURE_K[id] * error), items, confidence, factors };
};
const missing = (reason) => ({ available: false, reason, items: [], confidence: 0, factors: {} });

const EYE_LM = { L: [33, 133, 159, 145], R: [263, 362, 386, 374] };
const BROW_LM = { L: [70, 63, 105, 66, 107], R: [300, 293, 334, 296, 336] };

function agreement(blob, lm, ids, ipd) {
  const c = lmPolyCentroid(lm, ids);
  return clamp(1.25 - Math.hypot(blob.cx - c.x, blob.cy - c.y) / (0.14 * ipd), 0, 1);
}

function eyes(ctx) {
  const { labels, conf, W, H, axis, lm, ipd, capture } = ctx;
  const { L, R } = pair(labels, W, H, P.eye, axis);
  if (!L || !R) return missing(labels.includes(P.glasses) ? 'glasses' : 'oneSideHidden');
  const a = profile(L, W, ipd, true), b = profile(R, W, ipd, false);
  const height = (p) => Math.max(...p.samples.map((s) => s.bottom - s.top));
  const lid = (p, key) => { const base = (i) => p.outer.y / ipd + ((p.inner.y - p.outer.y) / ipd) * i; return p.samples.map((s, i) => s[key] - base((i + 0.5) / p.samples.length)); };
  const curve = (key) => mean(lid(a, key).map((v, i) => Math.abs(v - lid(b, key)[i])));
  const tilt = (p) => (p.inner.y - p.outer.y) / ipd;
  const yOff = Math.abs(L.cy - R.cy) / ipd, up = curve('top'), low = curve('bottom');
  const items = [
    item('width', a.width, b.width, rel(a.width, b.width)), item('height', height(a), height(b), rel(height(a), height(b))),
    item('area', a.area, b.area, rel(a.area, b.area)), item('cornerTilt', tilt(a), tilt(b), Math.abs(tilt(a) - tilt(b))),
    item('level', L.cy / ipd, R.cy / ipd, yOff), item('upperLid', null, null, up), item('lowerLid', null, null, low),
  ];
  const st = blobStats([L, R], conf, W);
  return finish('eyes', items, [[2, rel(a.width, b.width) * 0.5], [2, rel(height(a), height(b)) * 0.35], [1, rel(a.area, b.area) * 0.3], [2, yOff], [1, Math.abs(tilt(a) - tilt(b))], [2, up * 2], [1, low * 2]],
    { segmentation: st.prob, boundary: 0.5 + 0.5 * st.boundary, landmarks: Math.min(agreement(L, lm, EYE_LM.L, ipd), agreement(R, lm, EYE_LM.R, ipd)), occlusion: labels.includes(P.glasses) ? 0.45 : 1, ...capture });
}

function brows(ctx) {
  const { labels, conf, W, H, axis, lm, ipd, capture } = ctx;
  const { L, R } = pair(labels, W, H, P.brow, axis);
  if (!L || !R) return missing('oneSideHidden');
  const a = profile(L, W, ipd, true), b = profile(R, W, ipd, false), k = a.samples.length;
  const centre = (p) => p.samples.map((s) => (s.top + s.bottom) / 2);
  const thick = (p) => mean(p.samples.map((s) => s.bottom - s.top));
  const shape = (p) => { const c = centre(p), m = mean(c); return c.map((v) => v - m); };
  const peak = (p) => { const c = centre(p); return (c.indexOf(Math.min(...c)) + 0.5) / k; };
  const bend = (p) => { const c = centre(p); return (c[0] + c[k - 1]) / 2 - Math.min(...c); };
  const eye = pair(labels, W, H, P.eye, axis);
  const toEye = (brow, e, ids) => ((e ? e.cy : lmPolyCentroid(lm, ids).y) - brow.cy) / ipd;
  const dl = toEye(L, eye.L, EYE_LM.L), dr = toEye(R, eye.R, EYE_LM.R);
  const contour = mean(shape(a).map((v, i) => Math.abs(v - shape(b)[i]))), height = Math.abs(L.cy - R.cy) / ipd;
  const items = [
    item('height', L.cy / ipd, R.cy / ipd, height), item('length', a.width, b.width, rel(a.width, b.width)), item('thickness', thick(a), thick(b), rel(thick(a), thick(b))),
    item('curvature', bend(a), bend(b), Math.abs(bend(a) - bend(b))), item('peak', peak(a), peak(b), Math.abs(peak(a) - peak(b))),
    item('contour', null, null, contour), item('toEye', dl, dr, Math.abs(dl - dr)),
  ];
  const st = blobStats([L, R], conf, W);
  return finish('brows', items, [[3, height], [1, rel(a.width, b.width) * 0.35], [1, rel(thick(a), thick(b)) * 0.3], [1, Math.abs(bend(a) - bend(b)) * 2], [0.5, Math.abs(peak(a) - peak(b)) * 0.15], [2, contour * 2], [2, Math.abs(dl - dr)]],
    { segmentation: st.prob, boundary: 0.5 + 0.5 * st.boundary, landmarks: Math.min(agreement(L, lm, BROW_LM.L, ipd * 1.4), agreement(R, lm, BROW_LM.R, ipd * 1.4)), ...capture });
}

function mouth(ctx) {
  const { labels, conf, W, H, axis, lm, ipd, capture } = ctx;
  const lips = [P.ulip, P.llip, P.inner];
  const all = components(W, H, (i) => lips.includes(labels[i]))[0];
  if (!all) return missing('notFound');
  const off = (p) => signedOffset(axis, (p % W) + 0.5, ((p / W) | 0) + 0.5) / ipd;
  let lo = Infinity, hi = -Infinity, loY = [], hiY = [];
  for (const p of all.px) { const x = p % W; if (x < lo) { lo = x; loY = []; } if (x === lo) loY.push((p / W) | 0); if (x > hi) { hi = x; hiY = []; } if (x === hi) hiY.push((p / W) | 0); }
  const cl = mean(loY), cr = mean(hiY);
  const yAxis = lm[13].y, halfL = -signedOffset(axis, lo, yAxis) / ipd, halfR = signedOffset(axis, hi + 1, yAxis) / ipd;
  // lip heights and areas per side
  const area = { [P.ulip]: [0, 0], [P.llip]: [0, 0], [P.inner]: [0, 0] };
  const top = new Map(), height = new Map();
  for (const p of all.px) {
    const c = labels[p], s = off(p) < 0 ? 0 : 1, x = p % W, y = (p / W) | 0;
    area[c][s] += 1 / (ipd * ipd);
    if (c === P.ulip) { if (!top.has(x) || y < top.get(x)) top.set(x, y); }
    if (c !== P.inner) { const k = c + ':' + x; height.set(k, (height.get(k) || 0) + 1 / ipd); }
  }
  const lipH = (cls, sgn) => mean([...height].filter(([k]) => { const [c, x] = k.split(':').map(Number); const o = signedOffset(axis, x + 0.5, yAxis) / ipd; return c === cls && sgn * o > 0.03 && sgn * o < 0.2; }).map(([, v]) => v));
  const uL = lipH(P.ulip, -1), uR = lipH(P.ulip, 1), lL = lipH(P.llip, -1), lR = lipH(P.llip, 1);
  // cupid's bow: highest upper-lip point on each side of the centre
  const peakOf = (sgn) => { let b = null; for (const [x, y] of top) { const o = signedOffset(axis, x + 0.5, y) / ipd; if (sgn * o > 0.02 && sgn * o < 0.22 && (!b || y < b.y)) b = { x, y, o }; } return b; };
  const pl = peakOf(-1), pr = peakOf(1);
  const cornerDiff = Math.abs(cl - cr) / ipd;
  const items = [
    item('halfWidth', halfL, halfR, Math.abs(halfL - halfR)), item('cornerHeight', cl / ipd, cr / ipd, cornerDiff),
    item('upperLip', uL, uR, rel(uL, uR)), item('lowerLip', lL, lR, rel(lL, lR)),
    item('upperArea', area[P.ulip][0], area[P.ulip][1], rel(area[P.ulip][0], area[P.ulip][1])), item('lowerArea', area[P.llip][0], area[P.llip][1], rel(area[P.llip][0], area[P.llip][1])),
  ];
  const parts = [[2, Math.abs(halfL - halfR)], [5, cornerDiff], [1, rel(uL, uR) * 0.25], [1, rel(lL, lR) * 0.25], [1, rel(area[P.ulip][0], area[P.ulip][1]) * 0.2], [1, rel(area[P.llip][0], area[P.llip][1]) * 0.2]];
  if (pl && pr) {
    const mid = (pl.o + pr.o) / 2;                                        // philtrum position: between the two peaks of the bow
    items.push(item('cupidBow', pl.y / ipd, pr.y / ipd, Math.abs(pl.y - pr.y) / ipd), item('philtrum', null, null, Math.abs(mid)));
    parts.push([1.5, Math.abs(pl.y - pr.y) / ipd], [1.5, Math.abs(mid)]);
  }
  const openArea = area[P.inner][0] + area[P.inner][1];
  if (openArea > 0.004) items.push(item('opening', area[P.inner][0], area[P.inner][1], rel(area[P.inner][0], area[P.inner][1])));
  const st = blobStats([all], conf, W);
  return finish('mouth', items, parts, { segmentation: st.prob, boundary: 0.5 + 0.5 * st.boundary, landmarks: agreement(all, lm, [61, 291, 0, 17], ipd), expression: openArea > 0.03 ? 0.55 : 1, ...capture });
}

/*
  Face contour: distance from the axis to the edge of the face on each level. A level is only compared when BOTH edges are real face
  edges (skin next to background / neck). Edges against hair, clothing or an accessory are occluded and skipped.
*/
export function contourLevels({ labels, W, H, axis, ipd }, y0, y1, n = 16) {
  const face = new Set([P.skin, P.brow, P.eye, P.nose, P.inner, P.ulip, P.llip, P.glasses]);
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = Math.round(y0 + ((y1 - y0) * (i + 0.5)) / n);
    if (y < 0 || y >= H) continue;
    const ax = Math.round(axis.A.x + ((y - axis.A.y) * (axis.B.x - axis.A.x)) / ((axis.B.y - axis.A.y) || 1));
    if (ax < 1 || ax >= W - 1 || !face.has(labels[y * W + ax])) continue;
    const edge = (dir) => {
      let x = ax;
      while (x + dir >= 0 && x + dir < W && face.has(labels[y * W + x + dir])) x += dir;
      const beyond = x + dir >= 0 && x + dir < W ? labels[y * W + x + dir] : P.other;
      return { d: (Math.abs(x - ax) + 0.5) / ipd, x, open: beyond === P.bg || beyond === P.neck || beyond === P.ear };
    };
    const l = edge(-1), r = edge(1);
    out.push({ y, ax, left: l.d, right: r.d, xl: l.x, xr: r.x, ok: l.open && r.open });
  }
  return out;
}

function contourFeature(ctx, id, y0, y1, landmarkWidth) {
  const all = contourLevels(ctx, y0, y1), ok = all.filter((v) => v.ok);
  if (ok.length < 6) return missing('contourHidden');
  const L = mean(ok.map((v) => v.left)), R = mean(ok.map((v) => v.right));
  const contour = mean(ok.map((v) => Math.abs(v.left - v.right)));
  const items = [item('width', L, R, Math.abs(L - R)), item('area', L * (y1 - y0) / ctx.ipd, R * (y1 - y0) / ctx.ipd, rel(L, R)), item('contour', null, null, contour)];
  const seg = mean(ok.map((v) => (ctx.conf[v.y * ctx.W + v.xl] + ctx.conf[v.y * ctx.W + v.xr]) / 510));
  const agree = clamp(1.6 - Math.abs((L + R) - landmarkWidth) / (0.25 * landmarkWidth) , 0, 1);
  return finish(id, items, [[1, Math.abs(L - R) / 2], [1, contour / 2]], { segmentation: seg, coverage: clamp(ok.length / all.length, 0, 1), landmarks: agree, ...ctx.capture });
}

function jawAndChin(ctx) {
  const { lm, ipd } = ctx;
  const jaw = contourFeature(ctx, 'jaw', lm[14].y, lm[14].y + 0.7 * (lm[152].y - lm[14].y), Math.abs(lm[397].x - lm[172].x) / ipd);
  // jaw angle: slope of each jaw contour, only when the jaw was measurable
  const lv = contourLevels(ctx, lm[14].y, lm[152].y - 0.08 * (lm[152].y - lm[14].y)).filter((v) => v.ok);
  if (jaw.items.length && lv.length >= 6) {
    const slope = (key) => { const my = mean(lv.map((v) => v.y)), mv = mean(lv.map((v) => v[key] * ipd)); let a = 0, b = 0; for (const v of lv) { a += (v.y - my) * (v[key] * ipd - mv); b += (v.y - my) ** 2; } return (Math.atan(-a / (b || 1)) * 180) / Math.PI; };
    jaw.items.push(item('angle', slope('left'), slope('right'), Math.abs(slope('left') - slope('right'))));
  }
  // chin: lowest face pixels per column around the axis
  const { labels, W, H, axis, conf } = ctx;
  const bottom = [];
  const ax = axis.A.x + ((lm[152].y - axis.A.y) * (axis.B.x - axis.A.x)) / ((axis.B.y - axis.A.y) || 1);
  for (let x = Math.round(ax - 0.42 * ipd); x <= Math.round(ax + 0.42 * ipd); x++) {
    if (x < 0 || x >= W) continue;
    let y = Math.round(lm[17].y);
    // a lip that reaches lower on one side must not drop that column: step past it to the skin of the chin
    while (y >= 0 && y < H - 1 && (labels[y * W + x] === P.llip || labels[y * W + x] === P.inner)) y++;
    if (y < 0 || y >= H || labels[y * W + x] !== P.skin) continue;
    while (y + 1 < H && labels[(y + 1) * W + x] === P.skin) y++;
    const next = labels[Math.min(H - 1, y + 1) * W + x];
    if (next === P.neck || next === P.bg) bottom.push({ x, y, o: (x + 0.5 - ax) / ipd, c: conf[y * W + x] / 255 });
  }
  let chin = missing('contourHidden');
  if (bottom.length > 0.3 * ipd) {
    const deepest = Math.max(...bottom.map((b) => b.y)), tipPts = bottom.filter((b) => b.y >= deepest - 0.035 * ipd);
    const offset = mean(tipPts.map((b) => b.o));
    const side = (sgn) => bottom.filter((b) => sgn * (b.o - offset) > 0.04 && sgn * (b.o - offset) < 0.34);
    const drop = (sgn) => mean(side(sgn).map((b) => (deepest - b.y) / ipd));
    const dl = drop(-1), dr = drop(1);
    const items = [item('offset', null, null, Math.abs(offset)), item('shape', dl, dr, Math.abs(dl - dr))];
    const widths = contourLevels(ctx, lm[152].y - 0.22 * (lm[152].y - lm[17].y) - 1, lm[152].y - 0.22 * (lm[152].y - lm[17].y) + 1, 2).filter((v) => v.ok);
    if (widths.length) items.push(item('width', widths[0].left, widths[0].right, Math.abs(widths[0].left - widths[0].right)));
    chin = finish('chin', items, [[2, Math.abs(offset)], [2, Math.abs(dl - dr)]], { segmentation: mean(bottom.map((b) => b.c)), coverage: clamp(bottom.length / (0.7 * ipd), 0, 1), ...ctx.capture });
  }
  return { jaw, chin };
}

/*
  input: { labels, conf, gray, W, H, lm, axis, ipd, pose, lighting }
*/
export function analyzeFeatures(input) {
  const ctx = { ...input, capture: captureFactors(input) };
  const { lm, ipd } = ctx;
  const out = {};
  out.eyes = eyes(ctx);
  out.brows = brows(ctx);
  out.mouth = mouth(ctx);
  // a mask the person corrected is authoritative: disagreeing with the automatic landmarks must not discredit it
  const edited = ctx.edited || new Set();
  for (const [id, cls] of [['eyes', [P.eye]], ['brows', [P.brow]], ['mouth', [P.ulip, P.llip, P.inner]]]) {
    const f = out[id];
    if (!f.factors.landmarks || !cls.some((c) => edited.has(c))) continue;
    f.factors = { ...f.factors, landmarks: Math.max(f.factors.landmarks, 0.85) };
    f.confidence = confidenceOf(f.factors); f.available = f.confidence >= MIN_CONFIDENCE; f.reason = f.available ? null : 'lowConfidence';
  }
  out.cheeks = contourFeature(ctx, 'cheeks', lm[145].y + 0.12 * ipd, lm[0].y, Math.abs(lm[323].x - lm[93].x) / ipd);
  Object.assign(out, jawAndChin(ctx));
  const nose = analyzeNose(ctx);
  if (nose.available) {
    const factors = { centreline: nose.confidence, landmarks: clamp(1.3 - Math.abs(nose.tip.x - lm[1].x) / (0.2 * ipd), 0.3, 1), ...ctx.capture };
    // the nose sticks out of the face plane, so head turn distorts it sooner than the rest
    factors.pose = clamp(factors.pose - Math.max(0, Math.abs((ctx.pose && ctx.pose.turn) || 0) - 3) / 16, 0.05, 1);
    const confidence = confidenceOf(factors);
    out.nose = { ...nose, factors, confidence, available: confidence >= MIN_CONFIDENCE, reason: confidence >= MIN_CONFIDENCE ? null : 'lowConfidence', items: [] };
  } else out.nose = { ...nose, items: [], confidence: 0, factors: {} };
  return out;
}
