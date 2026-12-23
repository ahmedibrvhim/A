/*
  Full-length nose analysis (nasal root -> tip). Pure functions.

  The parsing model has ONE "nose" class: it usually starts near eye level and has no bridge / sidewall / alar / nostril classes. So the
  centreline is measured level by level from two sources, and every point says which one it used:
    'mask'   the model's nose boundary exists on that row: its midpoint and the shading symmetry are weighted equally
             (checked by bending real noses by known amounts: edges alone recovered only about a third of a bridge bend;
             shading alone recovered more but locked onto side-light edges on one face)
    'image'  DERIVED: the column about which the left and right shading edges of the dorsum mirror each other best
  A continuity path (dynamic programming) links the levels. It penalises jumps only; it never fits a straight root-to-tip line, so C and
  S bends survive. Landmarks give the HEIGHT of the root / tip / subnasale and the search window, never the horizontal result.
  All offsets are from the nose-free face axis (forehead 10, glabella 168, chin 152), in inter-pupillary distances (IPD), + = image right.
*/
import { P } from './classes.js';

export const LEVELS = 28;
export const NOSE_THRESH = 0.028;          // IPD: about 1.8 mm on a 63 mm IPD. Smaller differences are reported as straight / centred.
export const NOSE_K = 8;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

function blurGray(g, W, H, x0, y0, x1, y1) {                 // 3x3 binomial, only inside the box
  const out = new Float32Array(g.length);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    let v = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) v += g[clamp(y + j, 0, H - 1) * W + clamp(x + i, 0, W - 1)] * (2 - Math.abs(i)) * (2 - Math.abs(j));
    out[y * W + x] = v / 16;
  }
  return out;
}

// edges of the nose class on row y that contain / are nearest to `near`
function noseRun(labels, W, y, near, reach) {
  const row = y * W, runs = [];
  let start = -1;
  for (let x = Math.max(0, Math.floor(near - reach)); x <= Math.min(W - 1, Math.ceil(near + reach)); x++) {
    const on = labels[row + x] === P.nose;
    if (on && start < 0) start = x;
    if (!on && start >= 0) { runs.push([start, x]); start = -1; }
  }
  if (start >= 0) runs.push([start, Math.min(W, Math.ceil(near + reach) + 1)]);
  let best = null, bd = Infinity;
  for (const r of runs) { const d = near < r[0] ? r[0] - near : near > r[1] ? near - r[1] : 0; if (d < bd || (d === bd && best && r[1] - r[0] > best[1] - best[0])) { best = r; bd = d; } }
  return best;                                                // [left edge, right edge) in pixel-edge coordinates
}

export function noseCentreline({ labels, conf, gray, W, H, lm, axis, ipd }) {
  const xAt = (y) => axis.A.x + ((y - axis.A.y) * (axis.B.x - axis.A.x)) / ((axis.B.y - axis.A.y) || 1);
  const yRoot = lm[168].y, yTip = lm[1].y;
  if (!(yTip - yRoot > 6) || !(ipd > 20)) return null;
  const reach = 0.3 * ipd, u0 = Math.max(2, Math.round(0.04 * ipd)), u1 = Math.max(u0 + 4, Math.round(0.3 * ipd));
  const bx0 = Math.max(1, Math.floor(Math.min(xAt(yRoot), xAt(yTip)) - reach - u1 - 3)), bx1 = Math.min(W - 1, Math.ceil(Math.max(xAt(yRoot), xAt(yTip)) + reach + u1 + 3));
  const by0 = Math.max(1, Math.floor(yRoot - 0.12 * ipd)), by1 = Math.min(H - 1, Math.ceil(yTip + 0.12 * ipd));
  const g = gray ? blurGray(gray, W, H, bx0 - 1, by0 - 1, bx1 + 1, by1 + 1) : null;
  const gx = (x, y) => {
    const ix = Math.floor(x), f = x - ix; if (ix < 1 || ix >= W - 2) return 0;
    const at = (i) => g[y * W + i + 1] - g[y * W + i - 1];
    return at(ix) * (1 - f) + at(ix + 1) * f;
  };
  const stepY = (yTip - yRoot) / (LEVELS - 1), half = Math.max(1, Math.round(Math.max(stepY, 0.025 * ipd)));
  const cs = []; for (let d = -reach; d <= reach + 1e-9; d += 0.5) cs.push(d);
  const rows = [];
  for (let i = 0; i < LEVELS; i++) {
    const y = yRoot + i * stepY, iy = clamp(Math.round(y), 1, H - 2), ax = xAt(y);
    const run = noseRun(labels, W, iy, ax, reach);
    const width = run ? run[1] - run[0] : 0;
    const maskOk = !!run && width >= 0.14 * ipd && width <= 0.8 * ipd;
    const maskC = maskOk ? (run[0] + run[1]) / 2 - ax : null;
    const sym = cs.map((d) => {
      if (!g) return 0;
      let ab = 0, aa = 0, bb = 0;
      const c = ax + d - 0.5;
      for (let yy = Math.max(1, iy - half); yy <= Math.min(H - 2, iy + half); yy++) for (let u = u0; u <= u1; u++) {
        const a = gx(c + u, yy), b = -gx(c - u, yy);
        ab += a * b; aa += a * a; bb += b * b;
      }
      const n = (u1 - u0 + 1) * (2 * half + 1);
      return aa / n > 4 && bb / n > 4 ? ab / Math.sqrt(aa * bb) : 0;          // flat skin carries no evidence
    });
    const unary = cs.map((d, j) => (maskOk ? 0.8 * Math.exp(-(((d - maskC) / (0.045 * ipd)) ** 2)) + 0.8 * sym[j] : sym[j]));
    rows.push({ y, ax, run, maskOk, maskC, sym, unary });
  }
  // dynamic programme: best continuous path through the per-level scores
  const lambda = 0.0009 * ipd * ipd, n = cs.length;
  let cost = rows[0].unary.map((v) => v); const back = [];
  for (let i = 1; i < LEVELS; i++) {
    const nx = new Array(n), bk = new Int16Array(n);
    for (let j = 0; j < n; j++) {
      let best = -Infinity, arg = j;
      for (let k = Math.max(0, j - 12); k <= Math.min(n - 1, j + 12); k++) {
        const jump = (cs[j] - cs[k]) / ipd, v = cost[k] - lambda * jump * jump;
        if (v > best) { best = v; arg = k; }
      }
      nx[j] = best + rows[i].unary[j]; bk[j] = arg;
    }
    cost = nx; back.push(bk);
  }
  let j = cost.indexOf(Math.max(...cost));
  const path = new Array(LEVELS);
  for (let i = LEVELS - 1; i >= 0; i--) { path[i] = j; if (i) j = back[i - 1][j]; }
  const out = rows.map((r, i) => {
    const k = path[i], u = r.unary;
    let d = cs[k];
    if (k > 0 && k < n - 1) { const den = u[k - 1] - 2 * u[k] + u[k + 1]; if (den < -1e-9) d += clamp((0.25 * (u[k - 1] - u[k + 1])) / den, -0.25, 0.25); }
    let c = 0;
    if (r.maskOk) {
      const iy = clamp(Math.round(r.y), 0, H - 1), x = clamp(Math.round(r.ax + d), 0, W - 1);
      // the two sources disagreeing (mask midpoint vs shading path) is a reason to trust this row less
      c = (0.55 + 0.45 * (conf ? conf[iy * W + x] / 255 : 1)) * (1 - 0.5 * clamp(Math.abs(d - r.maskC) / (0.09 * ipd), 0, 1));
    } else c = clamp((r.sym[k] - 0.25) / 0.6, 0, 0.7);
    return { y: r.y, x: r.ax + d, off: d / ipd, t: i / (LEVELS - 1), source: r.maskOk ? 'mask' : 'image', conf: c, left: r.maskOk ? r.run[0] : null, right: r.maskOk ? r.run[1] : null };
  });
  out.unit = ipd;
  return out;
}

// shape of the centreline. pts: output of noseCentreline
export function noseShape(pts) {
  const good = pts.filter((p) => p.conf >= 0.2);
  if (good.length < LEVELS * 0.45) return null;
  // 3-point median removes single-row noise without flattening bends
  const off = good.map((p, i) => median(good.slice(Math.max(0, i - 1), i + 2).map((q) => q.off)));
  const band = (a, b) => median(off.filter((_, i) => good[i].t >= a && good[i].t <= b));
  const root = band(0, 0.18), upper = band(0, 0.33), middle = band(0.34, 0.66), lower = band(0.67, 1), tip = band(0.86, 1);
  if ([root, upper, middle, lower, tip].some((v) => v == null)) return null;
  const tRoot = 0.09, tTip = 0.93;
  const bow = off.map((v, i) => v - (root + ((tip - root) * (good[i].t - tRoot)) / (tTip - tRoot))).filter((_, i) => good[i].t > 0.12 && good[i].t < 0.9);
  const sorted = [...bow].sort((a, b) => a - b), q = (f) => sorted[Math.round(f * (sorted.length - 1))] || 0;
  const bowPos = Math.max(0, q(0.92)), bowNeg = Math.min(0, q(0.08));
  const shift = mean(off);
  const first = good[0], last = good[good.length - 1];
  const axisAngle = (Math.atan2((tip - root) * pts.unit, last.y - first.y) * 180) / Math.PI;      // root->tip line against the face axis
  const T = NOSE_THRESH;
  const curve = bowPos > T && bowNeg < -T ? 's' : bowPos > T || bowNeg < -T ? 'c' : 'straight';
  const angled = Math.abs(tip - root) > T * 1.3;
  const shifted = Math.abs(shift) > T && !angled;
  const lowerDeviated = Math.abs(upper) <= T && Math.abs(lower) > T * 1.3;
  const tipDeviated = Math.abs(tip - middle) > T * 1.3;
  return { root, upper, middle, lower, tip, shift, bowPos, bowNeg, maxBow: Math.max(bowPos, -bowNeg), curve, angled, shifted, lowerDeviated, tipDeviated, axisAngle };
}

// dark openings in the lower nose (no nostril class exists: DERIVED from luminance, only reported when one is found on each side)
export function findNostrils({ labels, gray, W, H, lm, ipd, centreX }) {
  if (!gray) return null;
  const y0 = Math.max(1, Math.round(lm[1].y - 0.02 * ipd)), y1 = Math.min(H - 2, Math.round(lm[2].y + 0.07 * ipd));
  const x0 = Math.max(1, Math.round(centreX - 0.38 * ipd)), x1 = Math.min(W - 2, Math.round(centreX + 0.38 * ipd));
  const vals = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (labels[y * W + x] === P.nose) vals.push(gray[y * W + x]);
  if (vals.length < 30) return null;
  const thr = median(vals) * 0.62, seen = new Set(), blobs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const s = y * W + x;
    if (seen.has(s) || gray[s] >= thr || labels[s] !== P.nose) continue;        // strictly inside the nose: moustache and lip shadow stay out
    const stack = [s], px = []; seen.add(s);
    while (stack.length) {
      const p = stack.pop(), qx = p % W, qy = (p / W) | 0; px.push(p);
      for (const [a, b] of [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]]) {
        const t = b * W + a;
        if (a >= x0 && a <= x1 && b >= y0 && b <= y1 && !seen.has(t) && gray[t] < thr && labels[t] === P.nose) { seen.add(t); stack.push(t); }
      }
    }
    const xs = px.map((p) => p % W), ys = px.map((p) => (p / W) | 0);
    blobs.push({ area: px.length, cx: mean(xs) + 0.5, cy: mean(ys) + 0.5, width: Math.max(...xs) - Math.min(...xs) + 1, height: Math.max(...ys) - Math.min(...ys) + 1, px });
  }
  const min = Math.max(4, 0.0012 * ipd * ipd);
  const L = blobs.filter((b) => b.area >= min && b.cx < centreX).sort((a, b) => b.area - a.area)[0];
  const R = blobs.filter((b) => b.area >= min && b.cx >= centreX).sort((a, b) => b.area - a.area)[0];
  return L && R ? { left: L, right: R } : null;
}

export function analyzeNose(input) {
  const { labels, W, H, lm, axis, ipd } = input;
  const pts = noseCentreline(input);
  if (!pts) return { available: false, reason: 'geometry' };
  const shape = noseShape(pts);
  const maskRows = pts.filter((p) => p.source === 'mask');
  if (!shape || maskRows.length < 6) return { available: false, reason: 'centreline', points: pts };
  // sidewalls: half widths left / right of the measured centre, per level
  const side = maskRows.filter((p) => p.t > 0.25 && p.t < 0.75).map((p) => ({ L: (p.x - p.left) / ipd, R: (p.right - p.x) / ipd }));
  const sidewall = side.length >= 3 ? { left: mean(side.map((s) => s.L)), right: mean(side.map((s) => s.R)) } : null;
  // alar contour: widest extent of the nose class in the base band, about the measured tip centre
  const tipX = median(pts.filter((p) => p.t > 0.86).map((p) => p.x));
  let aL = 0, aR = 0, baseY = lm[2].y;
  for (let y = Math.max(0, Math.round(lm[1].y - 0.14 * ipd)); y <= Math.min(H - 1, Math.round(lm[2].y + 0.08 * ipd)); y++) {
    const run = noseRun(labels, W, y, tipX, 0.55 * ipd);
    if (!run || run[0] > tipX || run[1] < tipX) continue;
    aL = Math.max(aL, (tipX - run[0]) / ipd); aR = Math.max(aR, (run[1] - tipX) / ipd); baseY = y;
  }
  const alar = aL && aR ? { left: aL, right: aR, width: aL + aR } : null;
  const nostrils = findNostrils({ ...input, centreX: tipX });
  const xAt = (y) => axis.A.x + ((y - axis.A.y) * (axis.B.x - axis.A.x)) / ((axis.B.y - axis.A.y) || 1);
  const columella = nostrils ? { x: (nostrils.left.cx + nostrils.right.cx) / 2, y: (nostrils.left.cy + nostrils.right.cy) / 2 } : null;
  if (columella) columella.off = (columella.x - xAt(columella.y)) / ipd;
  const rel = (a, b) => Math.abs(a - b) / Math.max(1e-6, (a + b) / 2);
  const parts = [
    ['tip', 0.26, Math.abs(shape.tip)],
    ['bridge', 0.24, (Math.abs(shape.upper) + Math.abs(shape.middle) + Math.abs(shape.lower)) / 3],
    ['curve', 0.24, shape.maxBow],
    ['sidewalls', 0.1, sidewall ? Math.abs(sidewall.left - sidewall.right) / 2 : null],
    ['alar', 0.1, alar ? Math.abs(alar.left - alar.right) / 2 : null],
    ['nostrils', 0.06, nostrils ? rel(nostrils.left.area, nostrils.right.area) * 0.12 : null],
  ].filter((p) => p[2] != null);
  const error = parts.reduce((s, p) => s + p[1] * p[2], 0) / parts.reduce((s, p) => s + p[1], 0);
  const maskShare = maskRows.length / pts.length;
  const coverage = pts.filter((p) => p.conf >= 0.2).length / pts.length;
  return {
    available: true, points: pts, shape, sidewall, alar, nostrils, columella,
    root: { x: pts[0].x, y: pts[0].y }, tip: { x: tipX, y: lm[1].y }, subnasale: { x: lm[2].x, y: lm[2].y, predicted: true }, baseY,
    error, score: 100 * Math.exp(-NOSE_K * error), maskShare, coverage,
    confidence: clamp(mean(pts.map((p) => p.conf)) * (0.6 + 0.4 * coverage), 0, 1),
  };
}
