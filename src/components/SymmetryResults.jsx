import { useEffect, useRef } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import { REGIONS } from '../symmetry/math.js';

/*
  Results dashboard (all three panels are drawn from the roll-corrected photo and the CURRENT midline, so they follow every edit):
    1. annotated original  - midline + offset error vectors (where the mirrored left pin lands vs the real right pin)
    2. double-left         - left half + its mirror image
    3. double-right        - right half + its mirror image
  Plus the overall score (with the formula spelled out) and the per-region breakdown.
*/
const OUT_W = 480;

function orient(A, B) { return B.y < A.y ? [B, A] : [A, B]; }

// left/right half-plane polygons (sgn +1 = image-left of the midline) and the reflection matrix for canvas.transform()
function halves(ctx, A0, B0) {
  const [A, B] = orient(A0, B0);
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, nx = -uy, ny = ux, L = 6000;
  const P0 = { x: A.x - ux * L, y: A.y - uy * L }, P1 = { x: B.x + ux * L, y: B.y + uy * L };
  const poly = (sgn) => {
    ctx.beginPath(); ctx.moveTo(P0.x, P0.y); ctx.lineTo(P1.x, P1.y);
    ctx.lineTo(P1.x + sgn * nx * L, P1.y + sgn * ny * L); ctx.lineTo(P0.x + sgn * nx * L, P0.y + sgn * ny * L); ctx.closePath();
  };
  const r00 = 2 * ux * ux - 1, r01 = 2 * ux * uy, r11 = 2 * uy * uy - 1;
  return { poly, mirror: [r00, r01, r01, r11, A.x - r00 * A.x - r01 * A.y, A.y - r01 * A.x - r11 * A.y] };
}

function drawComposite(ctx, src, mid, keepSgn, s, crop) {
  ctx.setTransform(s, 0, 0, s, -crop.x * s, -crop.y * s);
  ctx.fillStyle = '#0b0c0f'; ctx.fillRect(crop.x, crop.y, crop.w, crop.h);
  const h = halves(ctx, mid.A, mid.B);
  ctx.save(); h.poly(keepSgn); ctx.clip(); ctx.drawImage(src, 0, 0); ctx.restore();
  ctx.save(); h.poly(-keepSgn); ctx.clip(); ctx.transform(...h.mirror); ctx.drawImage(src, 0, 0); ctx.restore();
  ctx.strokeStyle = 'rgba(220,20,60,.55)'; ctx.lineWidth = 1 / s; ctx.beginPath(); ctx.moveTo(mid.A.x, mid.A.y); ctx.lineTo(mid.B.x, mid.B.y); ctx.stroke();
}

function drawAnnotated(ctx, src, snap, s, crop) {
  ctx.setTransform(s, 0, 0, s, -crop.x * s, -crop.y * s);
  ctx.drawImage(src, 0, 0);
  const { A, B } = snap.mid, px = 1 / s;
  ctx.save(); ctx.shadowColor = 'rgba(220,20,60,.9)'; ctx.shadowBlur = 6 * px;
  ctx.strokeStyle = '#ff2d55'; ctx.lineWidth = 1.6 * px; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); ctx.restore();
  if (snap.useOpt && snap.midMask) {                                            // secondary: constrained mask midline (dashed)
    ctx.save(); ctx.setLineDash([6 * px, 4 * px]); ctx.strokeStyle = '#a78bfa'; ctx.lineWidth = 1.5 * px;
    ctx.beginPath(); ctx.moveTo(snap.midMask.A.x, snap.midMask.A.y); ctx.lineTo(snap.midMask.B.x, snap.midMask.B.y); ctx.stroke(); ctx.restore();
  }
  for (const v of snap.vecs) {
    // exaggerate nothing: the vector is exactly (mirrored left pin) -> (real right pin)
    ctx.strokeStyle = '#f0b90b'; ctx.lineWidth = 1.8 * px; ctx.beginPath(); ctx.moveTo(v.refl.x, v.refl.y); ctx.lineTo(v.r.x, v.r.y); ctx.stroke();
    ctx.strokeStyle = 'rgba(237,237,240,.9)'; ctx.lineWidth = 1.2 * px; ctx.beginPath(); ctx.arc(v.refl.x, v.refl.y, 3 * px, 0, 6.2832); ctx.stroke();
    ctx.fillStyle = '#dc143c'; ctx.beginPath(); ctx.arc(v.r.x, v.r.y, 2.4 * px, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#ededf0'; ctx.beginPath(); ctx.arc(v.l.x, v.l.y, 2.4 * px, 0, 6.2832); ctx.fill();
  }
}

export default function SymmetryResults({ analysis, session, snap, regionLabel }) {
  const { t, lang } = useLang();
  const cvs = useRef([null, null, null]);
  const timer = useRef(0);
  const { crop } = session;
  const s = OUT_W / crop.w, outH = Math.max(1, Math.round(crop.h * s));
  const num = (v, d = 1) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));

  useEffect(() => {
    cvs.current.forEach((c) => { if (c) { c.width = OUT_W; c.height = outH; } });
  }, [crop.w, crop.h, outH, analysis]);

  useEffect(() => {
    if (!snap) return undefined;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const [a, b, c] = cvs.current.map((x) => x && x.getContext('2d'));
      if (a) drawAnnotated(a, analysis.canvas, snap, s, crop);
      if (b) drawComposite(b, analysis.canvas, snap.mid, +1, s, crop);     // keep the left half, mirror it onto the right
      if (c) drawComposite(c, analysis.canvas, snap.mid, -1, s, crop);     // keep the right half, mirror it onto the left
    }, 60);
    return () => clearTimeout(timer.current);
  }, [snap, analysis, s, crop]);

  const tone = (v) => (v >= 85 ? 'good' : v >= 70 ? 'mid' : 'low');
  const panels = [
    ['sym.panel.annot', 'sym.panel.annot.d'],
    ['sym.panel.left', 'sym.panel.left.d'],
    ['sym.panel.right', 'sym.panel.right.d'],
  ];
  return (
    <section className="card sym-results" aria-label={t('sym.results.title')}>
      <h2 className="card-title">{t('sym.results.title')}</h2>
      <div className="sym-panels">
        {panels.map(([k, d], i) => (
          <figure key={k} className="sym-panel">
            <canvas ref={(el) => { cvs.current[i] = el; }} style={{ aspectRatio: `${OUT_W} / ${outH}` }} role="img" aria-label={t(k)} />
            <figcaption><b>{t(k)}</b><span className="muted small">{t(d)}</span></figcaption>
          </figure>
        ))}
      </div>

      {snap && (
        <div className="sym-break">
          <div className="sym-total">
            <span className="sym-label">{t('sym.total')}</span>
            <b dir="ltr">{num(snap.total)}%</b>
            <span className="sym-heur">{t('sym.heuristic')}</span>
            <span className="muted small">{t('sym.total.d', { m: num(snap.maskScore), p: num(snap.pinsScore) })}</span>
            <code className="sym-formula" dir="ltr">{t('sym.formula')}</code>
            <span className="muted small" dir="auto">{t('sym.formula.vals', { e: num(snap.meanErr == null ? null : snap.meanErr * 100, 1), k: num(snap.k, 1) })}</span>
            {snap.maskInfo && snap.maskInfo.used > 0 && <span className="muted small">{t('sym.mask.cov', { p: num((100 * snap.maskInfo.used) / (snap.maskInfo.used + snap.maskInfo.skipped), 0) })}</span>}
          </div>
          <ul className="sym-bars">
            {REGIONS.map((r) => snap.regions[r] != null && (
              <li key={r}>
                <div className="sym-bar-top"><span>{regionLabel(r)}</span><b dir="ltr">{num(snap.regions[r])}%</b></div>
                <div className="sym-bar"><i className={tone(snap.regions[r])} style={{ width: `${Math.max(2, Math.min(100, snap.regions[r]))}%` }} /></div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="sym-disclaimer">{t('sym.disclaimer')}</p>
    </section>
  );
}
