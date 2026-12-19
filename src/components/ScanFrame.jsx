import { useEffect, useRef } from 'react';

/*
  Circular scanner frame.
    mode="scan"  the uploaded photo inside a ring with a rotating radar sweep, a moving scan line and a measuring grid (pure CSS)
    mode="done"  the straightened face, cropped to a circle, with the midline and every mirror pair marked (dots fade in one by one)
  props: src (object URL), pct (0..100, scan only), analysis + session + regions (done only), colorOf(regionScore) -> css colour
*/
const ORDER = ['brows', 'eyes', 'nose', 'cheeks', 'mouth', 'jaw', 'chin'];

export default function ScanFrame({ mode, src, pct = 0, analysis, session, regions, colorOf, label }) {
  const cv = useRef(null);

  useEffect(() => {
    if (mode !== 'done' || !analysis || !session || !cv.current) return undefined;
    const canvas = cv.current, SIZE = 520, dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = SIZE * dpr; canvas.height = SIZE * dpr;
    const ctx = canvas.getContext('2d');
    const { x, y, w, h } = session.crop, side = Math.max(w, h), cx = x + w / 2, cy = y + h / 2;
    const k = (SIZE * dpr) / side, X = (p) => (p.x - (cx - side / 2)) * k, Y = (p) => (p.y - (cy - side / 2)) * k;
    const pins = session.pins.filter((p) => p.enabled);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0; const t0 = performance.now(), DUR = reduce ? 1 : 1700;

    const draw = (tt) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.beginPath(); ctx.arc(canvas.width / 2, canvas.height / 2, canvas.width / 2, 0, Math.PI * 2); ctx.clip();
      ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(analysis.canvas, cx - side / 2, cy - side / 2, side, side, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      // midline
      const m = session.mid, mt = Math.min(1, tt * 2.2);
      ctx.strokeStyle = 'rgba(220,20,60,.95)'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([]);
      ctx.shadowColor = 'rgba(220,20,60,.9)'; ctx.shadowBlur = 10 * dpr;
      ctx.beginPath(); ctx.moveTo(X(m.A), Y(m.A)); ctx.lineTo(X(m.A) + (X(m.B) - X(m.A)) * mt, Y(m.A) + (Y(m.B) - Y(m.A)) * mt); ctx.stroke();
      ctx.shadowBlur = 0;
      // pairs
      pins.forEach((p, i) => {
        const a = Math.max(0, Math.min(1, (tt - 0.25 - (i / pins.length) * 0.6) * 6));
        if (a <= 0) return;
        const col = colorOf(regions[p.region]);
        ctx.globalAlpha = a;
        ctx.strokeStyle = col; ctx.lineWidth = 1.2 * dpr; ctx.setLineDash([3 * dpr, 4 * dpr]);
        ctx.beginPath(); ctx.moveTo(X(p.l), Y(p.l)); ctx.lineTo(X(p.r), Y(p.r)); ctx.stroke(); ctx.setLineDash([]);
        for (const q of [p.l, p.r]) {
          ctx.fillStyle = '#0b0b0d'; ctx.beginPath(); ctx.arc(X(q), Y(q), 5.2 * dpr, 0, 7); ctx.fill();
          ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X(q), Y(q), 3.6 * dpr, 0, 7); ctx.fill();
        }
        ctx.globalAlpha = 1;
      });
      ctx.restore();
    };
    const step = (now) => { const tt = Math.min(1, (now - t0) / DUR); draw(tt); if (tt < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [mode, analysis, session, regions, colorOf]);

  return (
    <div className={'scan scan-' + mode} role="img" aria-label={label}>
      <div className="scan-disc">
        {mode === 'scan' ? <img src={src} alt="" draggable="false" /> : <canvas ref={cv} />}
        {mode === 'scan' && (
          <>
            <i className="scan-grid" /><i className="scan-sweep" /><i className="scan-line" />
          </>
        )}
      </div>
      <i className="scan-ring r1" /><i className="scan-ring r2" />
      <i className="scan-tick" style={{ '--n': 0 }} /><i className="scan-tick" style={{ '--n': 1 }} /><i className="scan-tick" style={{ '--n': 2 }} /><i className="scan-tick" style={{ '--n': 3 }} />
      {mode === 'scan' && <b className="scan-pct" dir="ltr">{Math.round(pct)}%</b>}
    </div>
  );
}
export { ORDER };
