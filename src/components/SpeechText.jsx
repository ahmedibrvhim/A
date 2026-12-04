import { useEffect, useMemo, useState } from 'react';

/*
  Captions shown as a speech bubble right under the skull, as if he is saying them: a short block of words (up to ~6),
  the word being spoken lights up like a highlighter, the block changes as he goes on. Nothing shows while he is silent;
  dots, commas and quotes are never shown.

  Sync: the clip is decoded once and scanned (20 ms steps) for where he really speaks and where he pauses.
  1) words are spread over his SPEAKING time only (silence takes no word);
  2) every real pause is matched to the nearest full stop / comma of the text, so the words are re-aligned at each phrase
     (errors can't build up over a long speech).
  Until the scan is ready (or if it fails) a rough time-ratio is used.
*/
const END = /[.!?؟…]+["'”’)]*$/;
const SOFT = /[,;:،؛\-–—]+["'”’)]*$/;
const MAX_WORDS = 6, MAX_CHARS = 34;                 // one caption = a short block (wraps into 2-3 lines)
const clean = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');   // no dots, commas or quotes on screen

function build(text) {
  const words = (text || '').split(/\s+/).filter((w) => clean(w));
  const shown = words.map(clean);
  const chunks = [];
  let from = 0, chars = 0;
  words.forEach((w, i) => {
    chars += w.length + 1;
    const n = i - from + 1, last = i === words.length - 1;
    const next = words[i + 1];
    const full = n >= MAX_WORDS || (next && chars + next.length > MAX_CHARS && n >= 2);
    if (last || END.test(w) || (SOFT.test(w) && n >= 2) || full) { chunks.push({ from, to: i }); from = i + 1; chars = 0; }
  });
  let total = 0, ltotal = 0; const ends = [], lends = [];
  words.forEach((w, i) => {
    const len = Math.max(2, shown[i].length);
    ltotal += len; lends.push(ltotal);                                           // letters only (used with the voice scan)
    total += len + (END.test(w) ? 6 : SOFT.test(w) ? 3 : 0); ends.push(total);  // + pauses (used without the scan)
  });
  const bounds = [];                                           // punctuation boundaries: after word i, letter position lp
  words.forEach((w, i) => { if (i < words.length - 1 && (END.test(w) || SOFT.test(w))) bounds.push({ lp: lends[i] }); });
  return { words, shown, chunks, ends, total, lends, ltotal, bounds };
}

// ---- where is he really speaking? ----
const HOP = 0.02;
const scans = new Map();
function scan(url) {
  if (scans.has(url)) return scans.get(url);
  const p = fetch(url).then((r) => r.arrayBuffer()).then((ab) => {
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new AC(1, 1, 44100);
    return new Promise((res, rej) => { const q = ctx.decodeAudioData(ab, res, rej); if (q && q.then) q.then(res, rej); });
  }).then((buf) => {
    const ch = buf.getChannelData(0), step = Math.max(1, Math.round(buf.sampleRate * HOP)), n = Math.floor(ch.length / step);
    if (n < 5) return null;
    const e = new Float32Array(n);
    for (let f = 0; f < n; f++) { let s = 0; const o = f * step; for (let i = 0; i < step; i += 2) s += ch[o + i] * ch[o + i]; e[f] = Math.sqrt(s / (step / 2)); }
    const sorted = [...e].sort((a, b) => a - b), loud = sorted[Math.floor(n * 0.9)] || 0;
    const th = Math.max(0.006, loud * 0.12);
    const v = new Uint8Array(n); for (let f = 0; f < n; f++) v[f] = e[f] > th ? 1 : 0;
    const bridge = Math.round(0.14 / HOP), pause = Math.round(0.16 / HOP);   // < 0.14 s: between syllables, still speaking
    const runs = [];
    for (let f = 0; f < n;) {
      if (v[f]) { f++; continue; }
      let g = f; while (g < n && !v[g]) g++;
      if (f > 0 && g < n) { if (g - f <= bridge) for (let k = f; k < g; k++) v[k] = 1; else if (g - f >= pause) runs.push(f); }
      f = g;
    }
    const cum = new Float32Array(n + 1);
    for (let f = 0; f < n; f++) cum[f + 1] = cum[f] + (v[f] ? HOP : 0);
    if (cum[n] <= 0.3) return null;
    return { n, cum, total: cum[n], gaps: runs.map((f) => cum[f]) };      // gaps = speaking-time at which each real pause starts
  }).catch(() => null);
  scans.set(url, p);
  return p;
}

// speaking-time -> letter position, with an anchor at every pause that matches a punctuation mark of the text
function anchorsFor(env, data) {
  const A = [[0, 0]];
  let j0 = 0;
  for (const gv of env.gaps) {
    const fr = gv / env.total;
    let best = -1, bd = 1;
    for (let j = j0; j < data.bounds.length; j++) { const d = Math.abs(data.bounds[j].lp / data.ltotal - fr); if (d < bd) { bd = d; best = j; } }
    if (best >= 0 && bd < 0.12) { A.push([gv, data.bounds[best].lp]); j0 = best + 1; }
  }
  A.push([env.total, data.ltotal]);
  return A;
}
function mapPos(A, vt) {
  let k = 0;
  while (k < A.length - 2 && vt >= A[k + 1][0]) k++;
  const [x0, y0] = A[k], [x1, y1] = A[k + 1], w = x1 - x0;
  return w > 0 ? y0 + (y1 - y0) * Math.min(1, Math.max(0, (vt - x0) / w)) : y1;
}

export default function SpeechText({ text, playing, getAudio }) {
  const data = useMemo(() => build(text), [text]);
  const [at, setAt] = useState(-1);               // index of the word being spoken (-1 = silent)

  useEffect(() => {
    if (!playing) { setAt(-1); return undefined; }
    let raf = 0, prev = -2, env = null, on = true;
    const { ends, total, lends, ltotal, words } = data;
    const a0 = getAudio?.(), url = a0 && (a0.currentSrc || a0.src);
    let A = null;
    if (url) scan(url).then((m) => { if (on && m) { env = m; A = anchorsFor(m, data); } });
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const a = getAudio?.();
      let i = 0;
      if (a && a.duration && isFinite(a.duration)) {
        if (env) {
          const fp = Math.min(env.n, Math.max(0, (a.currentTime + 0.03) / HOP)), k = Math.floor(fp);
          const voiced = env.cum[k] + (env.cum[Math.min(env.n, k + 1)] - env.cum[k]) * (fp - k);
          const pos = Math.min(ltotal * 0.999, mapPos(A, voiced));
          while (i < words.length - 1 && lends[i] < pos) i += 1;
        } else {
          const pos = Math.min(0.999, Math.max(0, a.currentTime / a.duration)) * total;
          while (i < words.length - 1 && ends[i] < pos) i += 1;
        }
      }
      if (i !== prev) { prev = i; setAt(i); }
    };
    raf = requestAnimationFrame(tick);
    return () => { on = false; cancelAnimationFrame(raf); };
  }, [playing, data, getAudio]);

  if (!playing || at < 0 || !data.words.length) return null;
  const ci = Math.max(0, data.chunks.findIndex((c) => at >= c.from && at <= c.to));
  const c = data.chunks[ci];
  return (
    <div className="sp-bubble" aria-live="off">
      <p key={ci} className="sp-line">
        {data.shown.slice(c.from, c.to + 1).map((w, k) => {
          const i = c.from + k;
          return <span key={i} className={'sp-w' + (i < at ? ' said' : i === at ? ' now' : ' next')}>{w}</span>;
        })}
      </p>
    </div>
  );
}
