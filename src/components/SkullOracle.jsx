import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/*
  Mr. Skull + a speech CLOUD that comes out of his mouth.
  - Uses the same sprites as the home-page skull: skull-base.png, skull-mouth.png (11 jaw frames) and skull-brows.webp (mood poses).
  - There is no voice here: the jaw is driven by the letters being typed (vowels open wide, consonants half, pauses close it).
  - The cloud is a scalloped SVG outline fitted to the text (ResizeObserver), fed by puffs of smoke rising from the mouth.
  - The score sits at the top of the cloud and counts up; later score changes (the person edits the mask / pins) tween smoothly.

  props
    title, body  the words to say. When `speakKey` changes the skull types them again.
    score        number | null  big percentage inside the cloud
    mood         calm | stern | angry | menace | sad | surprised
    busy         true while analysing: the cloud shows animated dots after the text
    fmt          number formatter for the score (the page passes a locale-aware one)
*/
const FRAMES = 11, FX = 170, FY = 376, FW = 200, FH = 136;      // mouth sheet (same numbers as the home-page skull)
const BX = 145, BY = 203, BW = 240, BH = 120;                    // brow sheet
const MOODS = {
  calm: { row: 0, lv: 3 }, stern: { row: 0, lv: 6 }, angry: { row: 1, lv: 6 },
  menace: { row: 2, lv: 7 }, sad: { row: 3, lv: 6 }, surprised: { row: 4, lv: 6 },
};
const rnd = (i) => ((i * 9301 + 49297) % 233280) / 233280;
const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

function useTween(target, ms = 700) {
  const [v, setV] = useState(target == null ? 0 : target);
  const from = useRef(v);
  useEffect(() => {
    if (target == null) return undefined;
    if (reducedMotion()) { setV(target); from.current = target; return undefined; }
    const a = from.current, t0 = performance.now();
    let raf = 0;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      const cur = a + (target - a) * e; from.current = cur; setV(cur);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return target == null ? null : v;
}

// Scalloped "cloud" outline around a w x h box (clockwise path, every arc bulges outwards).
function cloudPath(w, h) {
  const b = 15;                                         // bump radius reserve
  const x0 = b, y0 = b, x1 = w - b, y1 = h - b;
  const edges = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
  let d = `M${x0},${y0}`, i = 0;
  for (const [ax, ay, bx, by] of edges) {
    const len = Math.hypot(bx - ax, by - ay), n = Math.max(2, Math.round(len / 46));
    for (let j = 1; j <= n; j++) {
      const px = ax + ((bx - ax) * j) / n, py = ay + ((by - ay) * j) / n;
      const chord = len / n, r = (chord / 2) * (1.02 + 0.32 * rnd(i++ + 3));
      d += ` A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${px.toFixed(1)},${py.toFixed(1)}`;
    }
  }
  return d + ' Z';
}

function CloudShape({ w, h }) {
  if (!w || !h) return null;
  return (
    <svg className="oracle-cloud-bg" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <defs>
        <linearGradient id="oc-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d1114" /><stop offset="1" stopColor="#0d0b0d" />
        </linearGradient>
      </defs>
      <path d={cloudPath(w, h)} fill="url(#oc-fill)" stroke="#8b0000" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

const Typed = ({ text, n }) => (<>{text.slice(0, n)}<span className="oracle-hide">{text.slice(n)}</span></>);

export default function SkullOracle({ title = '', body = '', score = null, mood = 'calm', speakKey = 0, busy = false, fmt = (v) => v.toFixed(1), onDone, onTap, tapLabel, hint, delay = 0 }) {
  const stageRef = useRef(null), mouthRef = useRef(null), browRef = useRef(null), bodyRef = useRef(null);
  const sheet = useRef(null), brows = useRef(null);
  const jaw = useRef(0), shown = useRef(0), frame = useRef(0), raf = useRef(0), skip = useRef(null);
  const [n, setN] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [open, setOpen] = useState(false);                     // the cloud has been "breathed out"
  const full = title + '\n' + body;
  const doneRef = useRef(onDone); doneRef.current = onDone;
  const shownScore = useTween(score, 650);

  // sprites
  const drawMouth = (k) => {
    const c = mouthRef.current, img = sheet.current;
    if (!c || !img || !img.complete) return;
    const ctx = c.getContext('2d'); ctx.clearRect(0, 0, 512, 512);
    ctx.drawImage(img, k * FW, 0, FW, FH, FX, FY, FW, FH);
  };
  const drawBrows = (m) => {
    const c = browRef.current, img = brows.current;
    if (!c || !img || !img.complete || !img.naturalWidth) return;
    const ctx = c.getContext('2d'); ctx.clearRect(0, 0, 512, 512);
    const p = MOODS[m] || MOODS.calm;
    ctx.drawImage(img, (p.lv - 1) * BW, p.row * BH, BW, BH, BX, BY, BW, BH);
  };
  useEffect(() => {
    const a = new Image(); a.onload = () => drawMouth(frame.current); a.src = '/skull-mouth.png?v=2'; sheet.current = a;
    const b = new Image(); b.onload = () => drawBrows(mood); b.src = '/skull-brows.webp?v=2'; brows.current = b;
    return () => { cancelAnimationFrame(raf.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { drawBrows(mood); }, [mood]);              // eslint-disable-line react-hooks/exhaustive-deps

  // jaw loop: eases the real openness towards the target the typewriter sets, draws the nearest of the 11 frames
  useEffect(() => {
    if (!speaking) return undefined;
    const loop = () => {
      const t = jaw.current, j = shown.current;
      shown.current = j + (t - j) * (t > j ? 0.55 : 0.28);
      const k = Math.max(0, Math.min(FRAMES - 1, Math.round(shown.current * (FRAMES - 1))));
      if (k !== frame.current) { frame.current = k; drawMouth(k); }
      if (stageRef.current) stageRef.current.style.setProperty('--lvl', shown.current.toFixed(2));
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf.current);
      shown.current = 0; frame.current = 0; drawMouth(0);
      if (stageRef.current) stageRef.current.style.setProperty('--lvl', '0');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speaking]);

  // typewriter
  useEffect(() => {
    if (!title && !body) { setN(0); setOpen(false); return undefined; }
    if (reducedMotion()) { setOpen(true); setN(full.length); doneRef.current && doneRef.current(); return undefined; }
    let i = 0, pause = 0, id = 0, wait = 0;
    setN(0); setOpen(!delay);
    const per = Math.max(1, Math.ceil(full.length / 240));
    const finish = () => { clearTimeout(wait); clearInterval(id); setOpen(true); setN(full.length); setSpeaking(false); jaw.current = 0; doneRef.current && doneRef.current(); };
    const start = () => { setOpen(true); setSpeaking(true); id = setInterval(() => {
      if (pause > 0) { pause--; jaw.current = 0; return; }
      i = Math.min(full.length, i + per); setN(i);
      const ch = full[i - 1] || ' ';
      if (/[.!?…؟]/.test(ch)) { pause = 8; jaw.current = 0; }
      else if (/[,;:،؛]/.test(ch)) { pause = 3; jaw.current = 0.08; }
      else if (/\s/.test(ch)) jaw.current = 0.05;
      else jaw.current = /[aeiouAEIOUاويىo]/.test(ch) ? 0.72 + 0.28 * rnd(i) : 0.3 + 0.3 * rnd(i + 7);
      if (i >= full.length) finish();
    }, 34); };
    wait = setTimeout(start, delay);
    skip.current = finish;
    return () => { clearTimeout(wait); clearInterval(id); setSpeaking(false); jaw.current = 0; skip.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speakKey]);

  // fit the cloud outline to the text
  useLayoutEffect(() => {
    const el = bodyRef.current; if (!el) return undefined;
    // outline = the real size of the cloud box, whatever padding the screen size gives it
    const read = () => setBox({ w: el.parentElement.offsetWidth, h: el.parentElement.offsetHeight });
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    if (ro) ro.observe(el);
    return () => ro && ro.disconnect();
  }, [open, score != null]);

  const tap = () => { if (skip.current) skip.current(); if (onTap) onTap(); };
  const tapKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tap(); } };
  const tapProps = onTap ? { role: 'button', tabIndex: 0, 'aria-label': tapLabel, onClick: tap, onKeyDown: tapKey } : {};

  const T = title.length;
  const tN = Math.min(n, T), bN = Math.max(0, n - T - 1);
  return (
    <div className={'oracle' + (speaking ? ' is-speaking' : '') + (open ? ' has-cloud' : '')}>
      <div className={'skull oracle-skull' + (speaking ? ' is-speaking' : '') + (onTap ? ' is-tappable' : '')} {...tapProps}>
        <div className="skull-stage" ref={stageRef}>
          <span className="skull-ring" aria-hidden="true" />
          <span className="skull-wave" aria-hidden="true" />
          <span className="skull-wave w2" aria-hidden="true" />
          <div className="skull-frame">
            <img src="/skull-base.png" alt="" className="skull-layer" draggable="false" />
            <canvas ref={browRef} width="512" height="512" className="skull-layer" />
            <canvas ref={mouthRef} width="512" height="512" className="skull-layer" />
          </div>
          {/* smoke that leaves his mouth and feeds the cloud */}
          <span className="oracle-puff p1" aria-hidden="true" /><span className="oracle-puff p2" aria-hidden="true" /><span className="oracle-puff p3" aria-hidden="true" />
          <span className="oracle-wisp w1" aria-hidden="true" /><span className="oracle-wisp w2" aria-hidden="true" /><span className="oracle-wisp w3" aria-hidden="true" /><span className="oracle-wisp w4" aria-hidden="true" />
        </div>
        {hint && <span className="oracle-hint" aria-hidden="true">{hint}</span>}
      </div>

      {open && (
        <div className="oracle-cloud" onClick={tap}>
          <CloudShape w={box.w} h={box.h} />
          <div className="oracle-cloud-body" ref={bodyRef}>
            {shownScore != null && (
              <div className="oracle-score" dir="ltr">
                <span className="oracle-num">{fmt(shownScore)}</span><span className="oracle-pct">%</span>
              </div>
            )}
            <p className="oracle-title" aria-hidden="true"><Typed text={title} n={tN} /></p>
            <p className="oracle-text" aria-hidden="true"><Typed text={body} n={bN} />{busy && <span className="oracle-dots"><i /><i /><i /></span>}</p>
            <p className="sym-sr" aria-live="polite">{title} {body}</p>
          </div>
        </div>
      )}
    </div>
  );
}
