/*
  Mouth shapes from the real voice (no text needed, works for English and Arabic alike).

  The whole clip is scanned once (50 steps per second). For every step we estimate:
    * loudness                      -> how far the jaw may open (quiet = small, loud = big) and silence = closed
    * the first two vowel formants  -> F1 = how open the vowel is, F2 = front/back (lip spreading vs rounding):
                                         A  F1 high            E  F1 mid, F2 high        I  F1 low, F2 very high
                                         O  F1 mid, F2 low     U  F1 low, F2 low
    * "hissy" sounds (s, sh, f, z)  -> teeth almost together, mouth spread
  The result is two curves, open (0..1) and width (0.6..1.15, 1 = neutral) that drive public/skull-mouth2.webp.
  Because the clip is known in advance the mouth can start moving a few milliseconds BEFORE the sound, like a real speaker.
*/
export const VHOP = 0.02;

// name, F1, F2 (Hz, adult male reference), jaw opening, mouth width
const PROTO = [
  ['a',  730, 1100, 1.00, 0.98],
  ['ae', 660, 1720, 0.80, 1.06],
  ['e',  530, 1850, 0.50, 1.09],
  ['i',  300, 2280, 0.20, 1.13],
  ['o',  500,  860, 0.62, 0.70],
  ['u',  320,  820, 0.26, 0.62],
  ['uh', 600, 1250, 0.60, 0.95],
];
export const PROTO_NAMES = PROTO.map(p => p[0]);

const cl = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const sm = (t) => { t = cl(t, 0, 1); return t * t * (3 - 2 * t); };

function smooth(a, sec) {                       // forward + backward one-pole = no lag
  const k = 1 - Math.exp(-VHOP / sec), o = new Float32Array(a.length);
  let y = a[0] || 0; for (let i = 0; i < a.length; i++) { y += (a[i] - y) * k; o[i] = y; }
  y = o[o.length - 1] || 0; for (let i = o.length - 1; i >= 0; i--) { y += (o[i] - y) * k; o[i] = y; }
  return o;
}

// linear prediction (Levinson-Durbin) -> coefficients a[1..p] of A(z) = 1 + sum a_k z^-k
function lpc(x, p) {
  const n = x.length, r = new Float64Array(p + 1);
  for (let k = 0; k <= p; k++) { let s = 0; for (let i = k; i < n; i++) s += x[i] * x[i - k]; r[k] = s; }
  r[0] = r[0] * 1.0001 + 1e-9;
  const a = new Float64Array(p + 1), tmp = new Float64Array(p + 1); a[0] = 1;
  let err = r[0];
  for (let i = 1; i <= p; i++) {
    let acc = r[i]; for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    for (let j = 1; j < i; j++) tmp[j] = a[j] + k * a[i - j];
    for (let j = 1; j < i; j++) a[j] = tmp[j];
    a[i] = k; err *= (1 - k * k);
    if (err <= 0) break;
  }
  return a;
}

// roots of z^p + a1 z^(p-1) + ... + ap  (Durand-Kerner)
function roots(a, p) {
  const re = new Float64Array(p), im = new Float64Array(p);
  for (let k = 0; k < p; k++) { const ang = 0.4 + (2 * Math.PI * k) / p; re[k] = 0.9 * Math.cos(ang); im[k] = 0.9 * Math.sin(ang); }
  for (let it = 0; it < 60; it++) {
    let move = 0;
    for (let k = 0; k < p; k++) {
      let pr = 1, pi = 0;                                     // polynomial value at z_k (Horner)
      for (let j = 1; j <= p; j++) { const t = pr * re[k] - pi * im[k] + a[j]; pi = pr * im[k] + pi * re[k]; pr = t; }
      let dr = 1, di = 0;                                     // prod (z_k - z_j)
      for (let j = 0; j < p; j++) if (j !== k) { const xr = re[k] - re[j], xi = im[k] - im[j]; const t = dr * xr - di * xi; di = dr * xi + di * xr; dr = t; }
      const den = dr * dr + di * di + 1e-30;
      const qr = (pr * dr + pi * di) / den, qi = (pi * dr - pr * di) / den;
      re[k] -= qr; im[k] -= qi; move += Math.abs(qr) + Math.abs(qi);
    }
    if (move < 1e-9) break;
  }
  return { re, im };
}

// first three formants of one window; returns null when nothing clear was found
function formants(w, fs, p) {
  const n = w.length, x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = (w[i] - (i ? 0.97 * w[i - 1] : 0)) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  const a = lpc(x, p), { re, im } = roots(a, p), f = [];
  for (let k = 0; k < p; k++) {
    if (im[k] <= 0.01) continue;
    const mag = Math.hypot(re[k], im[k]); if (mag >= 1 || mag < 0.5) continue;
    const hz = (Math.atan2(im[k], re[k]) * fs) / (2 * Math.PI), bw = (-Math.log(mag) * fs) / Math.PI;
    if (hz > 180 && hz < 4800 && bw < 450) f.push(hz);
  }
  f.sort((u, v) => u - v);
  return f.length >= 2 ? f : null;
}

export function analyseVisemes(samples, sampleRate) {
  const dec = Math.max(1, Math.round(sampleRate / 11025)), fs = sampleRate / dec;
  const x = new Float32Array(Math.floor(samples.length / dec));
  for (let i = 0; i < x.length; i++) { let s = 0; for (let d = 0; d < dec; d++) s += samples[i * dec + d]; x[i] = s / dec; }
  const hop = Math.round(VHOP * fs), win = Math.round(0.03 * fs), P = 12;
  const n = Math.max(2, Math.floor((x.length - win) / hop));
  const e = new Float32Array(n), F1 = new Float32Array(n), F2 = new Float32Array(n), F3 = new Float32Array(n), hiss = new Uint8Array(n);
  for (let f = 0; f < n; f++) {
    const o = f * hop, w = x.subarray(o, o + win);
    let mean = 0; for (let i = 0; i < win; i++) mean += w[i]; mean /= win;
    let s = 0, d2 = 0, zc = 0, prev = w[0] - mean;
    for (let i = 0; i < win; i++) { const v = w[i] - mean; s += v * v; if (i) { const dv = v - prev; d2 += dv * dv; if ((v >= 0) !== (prev >= 0)) zc++; } prev = v; }
    e[f] = Math.sqrt(s / win);
    if (e[f] < 0.006) continue;
    const rd = Math.sqrt(d2 / (s + 1e-12)), zcr = zc / win;
    if (rd > 1.15 && zcr > 0.25) { hiss[f] = 1; continue; }            // s / sh / f / z
    const fm = formants(w, fs, P);
    if (fm) { F1[f] = fm[0]; F2[f] = fm[1]; F3[f] = fm.length > 2 ? fm[2] : 0; }
  }
  // speaker size: F3 stays nearly constant across vowels, so it tells a small/large vocal tract apart
  const f3s = []; for (let f = 0; f < n; f++) if (F3[f] > 2000 && F3[f] < 4200) f3s.push(F3[f]);
  f3s.sort((u, v) => u - v);
  const scale = f3s.length > 8 ? cl(f3s[f3s.length >> 1] / 2500, 0.85, 1.25) : 1;
  const sortedE = [...e].sort((u, v) => u - v), ref = Math.max(0.02, sortedE[Math.floor(n * 0.9)]);
  const lo = 0.05 * ref, hi = 0.24 * ref;

  const open = new Float32Array(n), wide = new Float32Array(n).fill(1), vow = new Int8Array(n).fill(-1);
  for (let f = 0; f < n; f++) {
    const gain = sm((e[f] - lo) / (hi - lo)), loud = 0.55 + 0.45 * cl(e[f] / ref, 0, 1.15);
    if (gain <= 0) { open[f] = 0; wide[f] = 1; continue; }
    if (hiss[f]) { open[f] = 0.15 * gain; wide[f] = 1.07; continue; }
    // median of 3 frames on the formants (they jitter)
    const m3 = (A) => { const a = A[Math.max(0, f - 1)], b = A[f], c = A[Math.min(n - 1, f + 1)]; return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c)); };
    const f1 = m3(F1) / scale, f2 = m3(F2) / scale;
    if (!f1 || !f2) { open[f] = 0.5 * loud * gain; wide[f] = 0.97; continue; }
    let sw = 0, so = 0, sg = 0, best = -1, bw = 0;
    for (let k = 0; k < PROTO.length; k++) {
      const q = PROTO[k], d1 = (f1 - q[1]) / 140, d2 = (f2 - q[2]) / 330, w = Math.exp(-0.5 * (d1 * d1 + d2 * d2));
      sw += w; so += w * q[3]; sg += w * q[4]; if (w > bw) { bw = w; best = k; }
    }
    if (sw < 0.12) { open[f] = 0.55 * loud * gain; wide[f] = 0.97; vow[f] = 6; continue; }
    open[f] = (so / sw) * loud * gain; wide[f] = 1 + (sg / sw - 1) * (0.4 + 0.6 * gain); vow[f] = best;
  }
  return { n, hop: VHOP, open: smooth(open, 0.032), wide: smooth(wide, 0.05), vow, scale };
}
