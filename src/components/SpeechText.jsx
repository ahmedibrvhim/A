import { useEffect, useMemo, useRef, useState } from 'react';

/*
  Text under the skull. While he speaks, the words light up one by one, in time with the voice
  (position = audio.currentTime / audio.duration), the current word glows like an ember, and the box
  scrolls along. When he is silent the whole text is shown calmly.
*/
export default function SpeechText({ label, text, playing, getAudio }) {
  const words = useMemo(() => (text || '').split(/(\s+)/), [text]);       // keeps spaces and line breaks
  const count = useMemo(() => words.filter((w) => w.trim()).length, [words]);
  const [at, setAt] = useState(-1);                                       // index of the word being spoken (-1 = not speaking)
  const box = useRef(null);
  const cur = useRef(null);

  useEffect(() => {
    if (!playing) { setAt(-1); return undefined; }
    let raf = 0, prev = -2;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const a = getAudio?.();
      if (!a || !a.duration || !isFinite(a.duration)) { if (prev !== 0) { prev = 0; setAt(0); } return; }
      const i = Math.min(count - 1, Math.floor((a.currentTime / a.duration) * count * 1.02));
      if (i !== prev) { prev = i; setAt(i); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, text, count, getAudio]);

  useEffect(() => {                                                       // keep the spoken word in view
    const b = box.current, w = cur.current;
    if (!b || !w || at < 0) return;
    const br = b.getBoundingClientRect(), wr = w.getBoundingClientRect();
    if (wr.top < br.top + 30 || wr.bottom > br.bottom - 14) b.scrollBy({ top: wr.top - br.top - 50, behavior: 'smooth' });
  }, [at]);

  useEffect(() => { if (box.current) box.current.scrollTop = 0; }, [text]);

  let n = -1;
  return (
    <div ref={box} className={'sp-now' + (playing ? ' talking' : '')} aria-live="off">
      <strong key={label}>{label}</strong>
      <p key={text} className="sp-words">
        {words.map((w, k) => {
          if (!w.trim()) return w;
          n += 1;
          const state = at < 0 ? '' : n < at ? ' said' : n === at ? ' now' : ' next';
          return <span key={k} ref={n === at ? cur : null} className={'sp-w' + state} style={{ '--d': Math.min(n, 30) * 18 + 'ms' }}>{w}</span>;
        })}
      </p>
    </div>
  );
}
