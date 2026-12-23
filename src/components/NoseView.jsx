import { useEffect, useRef } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import { P } from '../symmetry/parsing/classes.js';

// Zoomed nose: model mask, measured centreline (solid dot = from the mask, hollow = derived from the image), sidewalls, alae, nostrils.
export default function NoseView({ analysis, labels, nose, axis }) {
  const { t, lang } = useLang();
  const ref = useRef(null);
  const { lm, ipd, canvas, width: W, height: H } = analysis;
  const fmt = (v) => (v == null ? '—' : (v * 100).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }));

  useEffect(() => {
    const c = ref.current; if (!c) return;
    const side = Math.max((lm[2].y - lm[168].y) * 1.4, ipd * 1.1), x0 = lm[1].x - side / 2, y0 = (lm[168].y + lm[2].y) / 2 - side / 2;
    const S = 640, k = S / side; c.width = S; c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.imageSmoothingQuality = 'high';
    g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    g.drawImage(canvas, 0, 0);
    g.fillStyle = 'rgba(167,139,250,.28)';
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, y0 + side); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, x0 + side); x++) if (labels[y * W + x] === P.nose) g.fillRect(x, y, 1, 1);
    const px = 1 / k;
    const xAt = (y) => axis.A.x + ((y - axis.A.y) * (axis.B.x - axis.A.x)) / ((axis.B.y - axis.A.y) || 1);
    g.strokeStyle = '#ff2d55'; g.lineWidth = 2 * px; g.setLineDash([8 * px, 6 * px]);
    g.beginPath(); g.moveTo(xAt(y0), y0); g.lineTo(xAt(y0 + side), y0 + side); g.stroke(); g.setLineDash([]);
    if (!nose || !nose.points) return;
    const dot = (x, y, r, fill, stroke) => { g.beginPath(); g.arc(x, y, r * px, 0, 6.2832); if (fill) { g.fillStyle = fill; g.fill(); } g.strokeStyle = stroke; g.lineWidth = 2 * px; g.stroke(); };
    g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 2 * px; g.beginPath();
    nose.points.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.stroke();
    for (const p of nose.points) {
      if (p.left != null) { dot(p.left, p.y, 2, '#22d3ee', '#22d3ee'); dot(p.right, p.y, 2, '#ffb020', '#ffb020'); }
      g.globalAlpha = 0.35 + 0.65 * p.conf; dot(p.x, p.y, 4, p.source === 'mask' ? '#fff' : null, '#fff'); g.globalAlpha = 1;
    }
    if (nose.available) {
      dot(nose.root.x, nose.root.y, 9, null, '#2ecc71'); dot(nose.tip.x, nose.tip.y, 9, null, '#f0b429');
      dot(nose.subnasale.x, nose.subnasale.y, 6, null, '#9ca3af');
      if (nose.alar) { g.strokeStyle = '#f472b6'; g.beginPath(); g.moveTo(nose.tip.x - nose.alar.left * ipd, nose.baseY); g.lineTo(nose.tip.x + nose.alar.right * ipd, nose.baseY); g.stroke(); }
      if (nose.nostrils) {
        g.fillStyle = 'rgba(46,204,113,.75)';
        for (const n of [nose.nostrils.left, nose.nostrils.right]) for (const q of n.px) g.fillRect(q % W, (q / W) | 0, 1, 1);
        dot(nose.columella.x, nose.columella.y, 4, null, '#2ecc71');
      }
    }
  }, [analysis, labels, nose, axis, lm, ipd, canvas, W, H]);

  const s = nose && nose.available ? nose.shape : null;
  const verdicts = !s ? [] : [
    s.curve === 's' ? 'sym.nose.s' : s.curve === 'c' ? 'sym.nose.c' : 'sym.nose.straight',
    s.angled ? 'sym.nose.angled' : s.shifted ? 'sym.nose.shifted' : 'sym.nose.centred',
    s.lowerDeviated && 'sym.nose.lower', s.tipDeviated && 'sym.nose.tipdev',
  ].filter(Boolean);
  const rows = !s ? [] : [
    ['sym.nose.root', fmt(s.root)], ['sym.nose.upper', fmt(s.upper)], ['sym.nose.middle', fmt(s.middle)], ['sym.nose.lowerb', fmt(s.lower)], ['sym.nose.tip', fmt(s.tip)],
    ['sym.nose.bow', fmt(s.maxBow)], ['sym.nose.angle', s.axisAngle.toFixed(1) + '°'],
    ['sym.nose.sidewalls', nose.sidewall ? fmt(nose.sidewall.left) + ' / ' + fmt(nose.sidewall.right) : '—'],
    ['sym.nose.alar', nose.alar ? fmt(nose.alar.left) + ' / ' + fmt(nose.alar.right) : '—'],
    ['sym.nose.nostrils', nose.nostrils ? nose.nostrils.left.area + ' / ' + nose.nostrils.right.area + ' px' : t('sym.unavailable')],
  ];
  return (
    <div className="sym-nose">
      <h3 className="sym-feats-h">{t('sym.nose.title')}</h3>
      <div className="sym-nose-grid">
        <canvas ref={ref} role="img" aria-label={t('sym.nose.title')} />
        <div>
          {s ? <p className="sym-nose-verdict">{verdicts.map((k) => t(k)).join(' · ')}</p> : <p className="muted">{t('sym.nose.na')}</p>}
          <ul className="sym-meas">{rows.map(([k, v]) => <li key={k}><span>{t(k)}</span><b dir="ltr">{v}</b></li>)}</ul>
          <p className="muted small">{t('sym.nose.legend')}</p>
        </div>
      </div>
    </div>
  );
}
