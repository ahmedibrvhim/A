import { useEffect, useMemo, useState } from 'react';
import { analyseSamples, alignPauses, buildWords, fallbackWordAt, mapPos, voicedAt, wordAt } from '../skull/captionSync.js';

/*
  Captions under the skull, WORD by WORD, as if he is typing what he says:
  - a word appears the moment he says it (words he has not said yet are not shown), the word being said is lit;
  - words are grouped in short phrases (they end at a full stop / comma, never more than 5 words); the phrase before stays
    above, dimmed, so the eye keeps the thread; when a new phrase starts the old one is replaced;
  - sync: the clip is scanned for where he really speaks and pauses, and every real pause is matched to its comma / full stop
    (see skull/captionSync.js). Clips are scanned in the background as soon as the page knows them (prefetchScans), so
    pressing play never waits. Until a scan exists, a plain time ratio is used.
*/

const scans = new Map();
export function scan(url) {
  if (scans.has(url)) return scans.get(url);
  const p = fetch(url).then((r) => r.arrayBuffer()).then((ab) => {
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new AC(1, 1, 44100);
    return new Promise((res, rej) => { const q = ctx.decodeAudioData(ab, res, rej); if (q && q.then) q.then(res, rej); });
  }).then((buf) => analyseSamples(buf.getChannelData(0), buf.sampleRate)).catch(() => null);
  scans.set(url, p);
  return p;
}
// scan the clips one after another while the browser is idle (never competes with the fire / skull animation)
export function prefetchScans(urls) {
  let on = true;
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
  const list = urls.filter(Boolean);
  (async () => {
    for (const u of list) {
      if (!on) return;
      if (scans.has(u)) continue;
      await new Promise((r) => idle(r));
      if (on) await scan(u);
    }
  })();
  return () => { on = false; };
}

const LEAD = 0.04;                                     // seconds: light the word a hair early (screen + audio latency)

export default function SpeechText({ text, playing, getAudio }) {
  const data = useMemo(() => buildWords(text), [text]);
  const [at, setAt] = useState(-1);                    // index of the word being said (-1 = silent)

  useEffect(() => {
    if (!playing) { setAt(-1); return undefined; }
    let raf = 0, prev = -2, env = null, A = null, on = true;
    const a0 = getAudio?.(), url = a0 && (a0.currentSrc || a0.src);
    if (url) scan(url).then((m) => { if (on && m && data.words.length) { env = m; A = alignPauses(m, data); } });
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const a = getAudio?.();
      let i = 0;
      if (a && a.duration && isFinite(a.duration)) {
        i = env && A
          ? wordAt(data, Math.min(data.total * 0.9999, mapPos(A, voicedAt(env, a.currentTime + LEAD))))
          : fallbackWordAt(data, a.currentTime + LEAD, a.duration);
      }
      if (i !== prev) { prev = i; setAt(i); }
    };
    raf = requestAnimationFrame(tick);
    return () => { on = false; cancelAnimationFrame(raf); };
  }, [playing, data, getAudio]);

  if (!playing || at < 0 || !data.words.length) return null;
  const pi = Math.max(0, data.phrases.findIndex((p) => at >= p.from && at <= p.to));
  const cur = data.phrases[pi], before = data.phrases[pi - 1];
  const line = (p, cls) => data.shown.slice(p.from, p.to + 1).map((w, k) => {
    const i = p.from + k;
    return <span key={i} className={'sp-w ' + cls(i)}>{w}</span>;
  });
  return (
    <div className="sp-bubble" aria-live="off">
      {before && <p key={'b' + (pi - 1)} className="sp-line sp-prev">{line(before, () => 'said')}</p>}
      <p key={'c' + pi} className="sp-line sp-cur">{line(cur, (i) => (i < at ? 'said' : i === at ? 'now' : 'wait'))}</p>
    </div>
  );
}
