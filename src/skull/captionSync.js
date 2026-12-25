/*
  Caption sync (pure functions, no React, no DOM) — used by components/SpeechText.jsx and tested in scripts/caption-test.mjs.

  1. buildWords(text)  -> the words of a speech, how long each one takes to say (a weight), and where the written pauses are.
  2. analyseSamples()  -> scans the real clip: where he speaks, where he really pauses (20 ms steps).
  3. alignPauses()     -> matches every real pause to the written pause (full stop / comma) it belongs to (best monotonic match),
                          so the words are re-aligned at every phrase and errors can never build up in a long speech.
  4. wordAt()          -> which word is being said at a given moment.
*/
export const END = /[.!?؟…]+["'”’)]*$/;
export const SOFT = /[,;:،؛\-–—]+["'”’)]*$/;
export const clean = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');   // no dots, commas or quotes on screen
const MARKS = /[\p{M}ـ]/gu;                                                  // Arabic tashkeel / tatweel take no time

// "i have been waiting for you .Welcome" -> a dot glued to the next word still ends a sentence
const prep = (text) => (text || '').replace(/([.!?؟…])(?=\p{L})/gu, '$1 ').replace(/\s+\.(?=\s|$)/g, '.');

// how long a word takes to say (relative): a fixed cost per word + its syllables (Latin) or letters (Arabic and others)
function weightOf(shown) {
  const w = shown.replace(MARKS, '');
  if (/[A-Za-z]/.test(w)) {
    const syl = (w.toLowerCase().replace(/e$/, '').match(/[aeiouy]+/g) || []).length || 1;
    return 0.7 + syl + Math.min(w.length, 12) * 0.08;
  }
  return 0.7 + Math.max(1, w.replace(/[\s‌‍]/g, '').length) * 0.5;
}

export function buildWords(text) {
  const words = prep(text).split(/\s+/).filter((w) => clean(w));
  const shown = words.map(clean);
  const kind = words.map((w, i) => (i === words.length - 1 ? 2 : END.test(w) ? 2 : SOFT.test(w) ? 1 : 0));   // pause after the word: 0 none, 1 comma, 2 sentence
  const cum = [];                                                                // cum[i] = weight up to the end of word i
  let total = 0;
  shown.forEach((s, i) => { total += weightOf(s); cum.push(total); });
  const bounds = [];                                                             // written pauses (not the end of the speech)
  kind.forEach((k, i) => { if (k && i < words.length - 1) bounds.push({ word: i, pos: cum[i], kind: k }); });
  return { words, shown, kind, cum, total, bounds, phrases: phrasesOf(shown, kind) };
}

/* Phrase = what is on screen together: it ends at a full stop / comma, and is never longer than MAX_WORDS (split evenly). */
const MAX_WORDS = 5;
function phrasesOf(shown, kind) {
  const out = [];
  let from = 0;
  const flush = (to) => {
    const n = to - from + 1, parts = Math.ceil(n / MAX_WORDS), size = Math.ceil(n / parts);
    for (let a = from; a <= to; a += size) out.push({ from: a, to: Math.min(to, a + size - 1) });
    from = to + 1;
  };
  shown.forEach((_, i) => { if (kind[i] || i === shown.length - 1) flush(i); });
  // a one-word phrase is glued to a neighbour of the same sentence ("Greetings, mortal." stays together; never a lonely word)
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    if (p.to === p.from && out.length > 1 && !(kind[p.to] === 2 && (i === 0 || kind[out[i - 1].to] === 2))) {
      const prev = out[i - 1], next = out[i + 1];
      if (next && kind[p.to] !== 2 && next.to - p.from < MAX_WORDS) { next.from = p.from; out.splice(i, 1); i--; }
      else if (prev && kind[prev.to] !== 2 && p.to - prev.from < MAX_WORDS) { prev.to = p.to; out.splice(i, 1); i--; }
    }
  }
  return out;
}

// ---- where is he really speaking? ----
export const HOP = 0.02;
export function analyseSamples(ch, sampleRate) {
  const step = Math.max(1, Math.round(sampleRate * HOP)), n = Math.floor(ch.length / step);
  if (n < 5) return null;
  const e = new Float32Array(n);
  for (let f = 0; f < n; f++) { let s = 0; const o = f * step; for (let i = 0; i < step; i += 2) s += ch[o + i] * ch[o + i]; e[f] = Math.sqrt(s / (step / 2)); }
  const sorted = Float32Array.from(e).sort(), loud = sorted[Math.floor(n * 0.9)] || 0;
  const th = Math.max(0.006, loud * 0.12);
  const v = new Uint8Array(n); for (let f = 0; f < n; f++) v[f] = e[f] > th ? 1 : 0;
  const bridge = Math.round(0.14 / HOP), pause = Math.round(0.16 / HOP);     // < 0.14 s: between syllables, still speaking
  const runs = [];
  for (let f = 0; f < n;) {
    if (v[f]) { f++; continue; }
    let g = f; while (g < n && !v[g]) g++;
    if (f > 0 && g < n) { if (g - f <= bridge) for (let k = f; k < g; k++) v[k] = 1; else if (g - f >= pause) runs.push({ f, len: g - f }); }
    f = g;
  }
  const cum = new Float32Array(n + 1);
  for (let f = 0; f < n; f++) cum[f + 1] = cum[f] + (v[f] ? HOP : 0);
  if (cum[n] <= 0.3) return null;
  return { n, cum, total: cum[n], gaps: runs.map((r) => ({ t: cum[r.f], len: r.len * HOP })) };   // t = speaking-time where each real pause starts
}

/* Match real pauses to written pauses: monotonic best match (dynamic programming). Unmatched written commas are cheap
   (TTS often glides over them); unmatched full stops and unmatched real pauses cost more. */
export function alignPauses(env, data) {
  const G = env.gaps, B = data.bounds, P = G.length, Q = B.length, MAXD = 0.14;
  const gf = G.map((g) => g.t / env.total), bf = B.map((b) => b.pos / data.total);
  const skipG = (i) => 0.05 + Math.min(0.04, G[i].len * 0.04);               // a long unexplained pause is suspicious
  const skipB = (j) => (B[j].kind === 2 ? 0.06 : 0.02);
  const D = Array.from({ length: P + 1 }, () => new Float64Array(Q + 1)), T = Array.from({ length: P + 1 }, () => new Uint8Array(Q + 1));
  for (let i = 1; i <= P; i++) { D[i][0] = D[i - 1][0] + skipG(i - 1); T[i][0] = 1; }
  for (let j = 1; j <= Q; j++) { D[0][j] = D[0][j - 1] + skipB(j - 1); T[0][j] = 2; }
  for (let i = 1; i <= P; i++) for (let j = 1; j <= Q; j++) {
    const d = Math.abs(gf[i - 1] - bf[j - 1]);
    let best = D[i - 1][j] + skipG(i - 1), t = 1;
    const b2 = D[i][j - 1] + skipB(j - 1); if (b2 < best) { best = b2; t = 2; }
    if (d <= MAXD) { const m = D[i - 1][j - 1] + d * 0.9; if (m < best) { best = m; t = 3; } }
    D[i][j] = best; T[i][j] = t;
  }
  const A = [[env.total, data.total]];
  for (let i = P, j = Q; i > 0 || j > 0;) {
    const t = T[i][j];
    if (t === 3) { A.push([G[i - 1].t, B[j - 1].pos]); i--; j--; } else if (t === 1) i--; else j--;
  }
  A.push([0, 0]);
  return A.reverse();
}

// speaking-time -> weight position (straight lines between the anchors)
export function mapPos(A, vt) {
  let k = 0;
  while (k < A.length - 2 && vt >= A[k + 1][0]) k++;
  const [x0, y0] = A[k], [x1, y1] = A[k + 1], w = x1 - x0;
  return w > 0 ? y0 + (y1 - y0) * Math.min(1, Math.max(0, (vt - x0) / w)) : y1;
}

// clock time (seconds in the clip) -> speaking time
export function voicedAt(env, t) {
  const fp = Math.min(env.n, Math.max(0, t / HOP)), k = Math.floor(fp);
  return env.cum[k] + (env.cum[Math.min(env.n, k + 1)] - env.cum[k]) * (fp - k);
}

// index of the word being said (a word stays lit through the pause that follows it)
export function wordAt(data, pos) {
  const { cum } = data;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] >= pos - 1e-9) hi = mid; else lo = mid + 1; }
  return lo;
}

// no scan (yet): plain time ratio, with a little room for the written pauses
export function fallbackWordAt(data, t, duration) {
  const { words, kind, cum } = data;
  let total = 0; const ends = words.map((_, i) => { total += (cum[i] - (cum[i - 1] || 0)) + (kind[i] === 2 ? 1.6 : kind[i] === 1 ? 0.8 : 0); return total; });
  const pos = Math.min(0.999, Math.max(0, t / duration)) * total;
  let i = 0; while (i < words.length - 1 && ends[i] < pos) i++;
  return i;
}
