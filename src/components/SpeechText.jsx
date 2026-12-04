import { useEffect, useMemo, useRef, useState } from 'react';

/*
  TikTok-style captions. Instead of a box with the full text, only a short line (2-4 words) is on screen at a time:
  big bold words with a dark outline, the word being spoken pops in a hot ember colour, and the line changes
  as the voice moves on. Nothing is shown while he is silent.
  Timing: position = audio.currentTime / audio.duration, spread over the words by their length (+ a pause after
  commas / full stops), so long words get more time than short ones.
*/
const END = /[.!?؟…]+["'”’)]*$/;
const SOFT = /[,;:،؛\-–—]+["'”’)]*$/;
const MAX_WORDS = 6, MAX_CHARS = 34;                 // one caption = a short block of up to ~6 words (wraps into 2-3 lines)
const clean = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');   // no dots, commas or quotes on screen

function build(text) {
  const words = (text || '').split(/\s+/).filter((w) => clean(w));
  const shown = words.map(clean);
  const chunks = [];                              // [{ from, to }]  word index range of each caption line
  let from = 0, chars = 0;
  words.forEach((w, i) => {
    chars += w.length + 1;
    const n = i - from + 1, last = i === words.length - 1;
    const next = words[i + 1];
    const full = n >= MAX_WORDS || (next && chars + next.length > MAX_CHARS && n >= 2);
    if (last || END.test(w) || (SOFT.test(w) && n >= 2) || full) { chunks.push({ from, to: i }); from = i + 1; chars = 0; }
  });
  // cumulative "time weight" of every word: its letters + a pause after punctuation
  const ends = []; let total = 0;
  words.forEach((w) => { total += Math.max(2, w.length) + (END.test(w) ? 6 : SOFT.test(w) ? 3 : 0); ends.push(total); });
  return { words, shown, chunks, ends, total };
}

export default function SpeechText({ text, playing, getAudio }) {
  const data = useMemo(() => build(text), [text]);
  const [at, setAt] = useState(-1);               // index of the word being spoken (-1 = silent)

  useEffect(() => {
    if (!playing) { setAt(-1); return undefined; }
    let raf = 0, prev = -2;
    const { ends, total, words } = data;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const a = getAudio?.();
      let i = 0;
      if (a && a.duration && isFinite(a.duration)) {
        const pos = Math.min(0.999, Math.max(0, a.currentTime / a.duration)) * total;
        while (i < words.length - 1 && ends[i] < pos) i += 1;
      }
      if (i !== prev) { prev = i; setAt(i); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, data, getAudio]);

  if (!playing || at < 0 || !data.words.length) return <div className="sp-cap" aria-hidden="true" />;
  const ci = Math.max(0, data.chunks.findIndex((c) => at >= c.from && at <= c.to));
  const c = data.chunks[ci];
  return (
    <div className="sp-cap talking" aria-live="off">
      <p key={ci} className="sp-line">
        {data.shown.slice(c.from, c.to + 1).map((w, k) => {
          const i = c.from + k;
          return <span key={i} className={'sp-w' + (i < at ? ' said' : i === at ? ' now' : ' next')}>{w}</span>;
        })}
      </p>
    </div>
  );
}
