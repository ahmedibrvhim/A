// Continuous jaw / cheek / chin comparison from the segmentation boundary. Diagnostic only: it does not change the score.
export const BANDS = { cheeks: [0.1, 0.55], jaw: [0.55, 0.85], chin: [0.85, 0.98] };
const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;

export function compareContours(mask, valid, W, H, mid, eyeY, chinY, S, axisFor) {
  const at = (x, y) => { const i = Math.floor(x), j = Math.floor(y); return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i; };
  const edge = (cx, cy, dx, dy) => {
    for (let d = 0; d < 2 * S; d++) {
      const p = at(cx + dx * d, cy + dy * d);
      if (p < 0) return null;                                          // cut by the frame
      if (!mask[p]) {
        if (d < 2) return null;
        const q = at(cx + dx * (d + 2), cy + dy * (d + 2));
        return { d, sure: !valid || (!!valid[p] && (q < 0 || !!valid[q])) };
      }
    }
    return null;
  };
  const out = {};
  for (const [name, [a, b]] of Object.entries(BANDS)) {
    const axis = axisFor ? axisFor(name) : mid;
    const samples = [], N = 40;
    let gap = 0, longestGap = 0;
    if (axis) {
      const vx = axis.B.x - axis.A.x, vy = axis.B.y - axis.A.y, len = Math.hypot(vx, vy) || 1;
      const nx = vy / len, ny = -vx / len;                              // points to image-right
      for (let k = 0; k < N; k++) {
        const y = eyeY + (chinY - eyeY) * (a + ((b - a) * (k + 0.5)) / N), t = (y - axis.A.y) / (vy || 1);
        const cx = axis.A.x + t * vx, l = edge(cx, y, -nx, -ny), r = edge(cx, y, nx, ny);
        if (l && r && l.sure && r.sure) { samples.push({ k, t: (t * len) / S, l: l.d / S, r: r.d / S }); gap = 0; }
        else longestGap = Math.max(longestGap, ++gap);
      }
    }
    const coverage = samples.length / N;
    if (coverage < 0.5) { out[name] = { coverage, longestGap, samples, deviation: null, width: null, curvature: null, spread: null }; continue; }
    const diff = samples.map((q) => Math.abs(q.l - q.r)), deviation = mean(diff);
    // curvature: quadratic fit on each unbroken section (at most one row missing), using real sample positions; never across larger gaps
    const runs = [];
    samples.forEach((q, i) => { if (!i || q.k - samples[i - 1].k > 2) runs.push([]); runs[runs.length - 1].push(q); });
    let sum = 0, n = 0;
    for (const run of runs) {
      if (run.length < 8) continue;
      const cl = quadratic(run, 'l'), cr = quadratic(run, 'r');
      if (cl != null && cr != null) { sum += Math.abs(cl - cr) * run.length; n += run.length; }
    }
    out[name] = {
      coverage, longestGap, samples, deviation,
      width: Math.abs(mean(samples.map((q) => q.l)) - mean(samples.map((q) => q.r))),
      curvature: n ? sum / n : null,
      spread: Math.sqrt(mean(diff.map((v) => (v - deviation) ** 2)) / diff.length),    // standard error of rows; not a calibrated interval
    };
  }
  return out;
}

// second derivative of a least-squares quadratic d = c0 + c1 u + c2 u^2 (u centred for numerical stability)
function quadratic(run, key) {
  const t0 = mean(run.map((q) => q.t));
  const M = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const q of run) { const u = q.t - t0, row = [1, u, u * u]; row.forEach((v, i) => { row.forEach((w, j) => { M[i][j] += v * w; }); M[i][3] += v * q[key]; }); }
  for (let i = 0; i < 3; i++) {
    if (Math.abs(M[i][i]) < 1e-12) return null;
    for (let j = i + 1; j < 3; j++) { const f = M[j][i] / M[i][i]; for (let c = i; c < 4; c++) M[j][c] -= f * M[i][c]; }
  }
  return (2 * M[2][3]) / M[2][2];
}

// Heuristic reliability rules (not statistically calibrated). Each region takes its worst relevant factor.
const COMMON = ['roll', 'turn', 'nod', 'res', 'axis', 'drift', 'blur', 'landmarks'];
const USES = { eyes: [], brows: [], nose: ['light'], mouth: ['light'], cheeks: ['mask', 'light'], jaw: ['mask', 'light'], chin: ['mask', 'light'] };
const EXPR = { eyes: ['eyes'], brows: ['brows'], nose: [], mouth: ['mouth', 'smile'], cheeks: ['smile'], jaw: ['mouth'], chin: ['mouth', 'smile'] };
export function regionConfidence(factors, flags, contour, axisUnc = {}) {
  const rank = { good: 0, moderate: 1, poor: 2 }, names = ['good', 'moderate', 'poor'];
  return Object.keys(USES).map((id) => {
    let worst = 0;
    const reasons = [], hit = (n, why) => { if (n > 0) reasons.push(why); worst = Math.max(worst, n); };
    for (const f of factors) if (COMMON.includes(f.id) || USES[id].includes(f.id)) hit(rank[f.tier], f.id);
    if (EXPR[id].some((e) => flags.includes(e))) hit(1, 'expr');
    if (id in axisUnc) { const u = axisUnc[id]; hit(u == null ? 2 : u <= 0.02 ? 0 : u <= 0.04 ? 1 : 2, 'axis'); }
    const c = contour && contour[id];
    if (USES[id].includes('mask')) hit(!c ? 2 : c.coverage >= 0.8 ? 0 : c.coverage >= 0.5 ? 1 : 2, 'coverage');
    return { id, tier: names[worst], reasons: [...new Set(reasons)], deviation: c ? c.deviation : null };
  });
}

// Sharpness: variance of the Laplacian over the eye band, on a fixed 200 px wide resample so photo size does not matter.
export function sharpness(canvas, lm) {
  try {
    const x0 = lm[33].x, w = Math.abs(lm[263].x - x0), y0 = lm[33].y - w * 0.25;
    const c = document.createElement('canvas'); c.width = 200; c.height = 100;
    const g = c.getContext('2d'); g.drawImage(canvas, x0, y0, w, w / 2, 0, 0, 200, 100);
    const d = g.getImageData(0, 0, 200, 100).data, v = [];
    const L = (x, y) => { const i = (y * 200 + x) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
    for (let y = 1; y < 99; y++) for (let x = 1; x < 199; x++) v.push(4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1));
    const m = mean(v);
    return mean(v.map((q) => (q - m) ** 2));
  } catch (e) { return null; }
}

// Edge-aware refinement (grayscale guided filter) of the face probability map. The raw map is left untouched.
export function guidedFilter(guide, p, W, H, r = 4, eps = 0.002) {
  const box = (src) => {
    const I = new Float64Array((W + 1) * (H + 1)), out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += src[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + s; } }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const a = Math.max(0, x - r), b = Math.min(W, x + r + 1), c = Math.max(0, y - r), d = Math.min(H, y + r + 1);
      out[y * W + x] = (I[d * (W + 1) + b] - I[c * (W + 1) + b] - I[d * (W + 1) + a] + I[c * (W + 1) + a]) / ((b - a) * (d - c));
    }
    return out;
  };
  const mI = box(guide), mp = box(p), II = box(guide.map((v) => v * v)), Ip = box(guide.map((v, i) => v * p[i]));
  const A = new Float32Array(W * H), B = new Float32Array(W * H);
  for (let i = 0; i < A.length; i++) { A[i] = (Ip[i] - mI[i] * mp[i]) / (II[i] - mI[i] * mI[i] + eps); B[i] = mp[i] - A[i] * mI[i]; }
  const mA = box(A), mB = box(B);
  return Float32Array.from(guide, (v, i) => Math.max(0, Math.min(1, mA[i] * v + mB[i])));
}
