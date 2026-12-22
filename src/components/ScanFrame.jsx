import { useEffect, useRef, useState } from 'react';
import { drawHalfComposite, maskSymmetryOverlay, padCanvas } from '../symmetry/composite.js';

/*
  Circular scanner frame.
    mode="scan"  the uploaded photo inside a ring (a progress ring around it; no sweep / scan line). The scan is a TIMELINE (tl = 0..1) that shows every
                 real step of the analysis:
                   0.00  landmark dots appear on the face, the eye line is drawn (as the photo was taken)
                   0.18  human check
                   0.34  levelling: the straightened photo spins from its original tilt to level
                   0.60  the face outline (segmentation mask) is traced
                   0.80  the midline is drawn and every mirror pair is linked
                 The photo first fits the circle, then glides so the FACE fills it (`scan.face`), 
    mode="done"  points (midline + coloured feature points) / mask / left / right, same framing as the scan; `flip` mirrors the picture. Outside the photo repeats the
                 nearest edge pixel (never black).
  props: src (object URL), pct, tl, scan {face, level, mask, plan}, onMatch, analysis + session + regions (done), colorOf, view, flip
*/
const ORDER = ['brows', 'eyes', 'nose', 'cheeks', 'mouth', 'jaw', 'chin'];
export const TL = { human: 0.18, level: 0.34, mask: 0.6, mid: 0.8 };

// Where to place a photo (nat = its pixel size) inside the square disc. All numbers are % of the disc size.
// Once the face is found it is zoomed to fill the disc, hair to chin, and kept in the exact centre.
// Parts of the disc that fall outside the photo are filled with the nearest edge pixel (see EdgeFill).
function framing(nat, face) {
  if (!nat) return null;
  const fw = face ? face.w * nat.w : 0, fh = face ? face.h * nat.h : 0;
  const side = face ? Math.max(fh * 1.6, fw * 1.65) : Math.min(nat.w, nat.h);
  // the face box starts at the forehead, so the centre is lifted to make room for the hair
  const cx = face ? face.cx : 0.5, cy = face ? face.cy - face.h * 0.15 : 0.5;
  const W = (nat.w / side) * 100, H = (nat.h / side) * 100;
  const left = 50 - cx * W, top = 50 - cy * H;
  const lock = face ? { l: left + (face.cx - face.w / 2) * W, t: top + (face.cy - face.h / 2) * H, w: face.w * W, h: face.h * H } : null;
  return { left, top, W, H, lock };
}

// The photo grown by a border that repeats its nearest edge pixel, drawn behind the sharp photo.
function EdgeFill({ url }) {
  const ref = useRef(null);
  useEffect(() => {
    let on = true;
    const img = new Image();
    img.onload = () => {
      const c = ref.current;
      if (!on || !c) return;
      const k = Math.min(1, 560 / Math.max(img.naturalWidth, img.naturalHeight));
      const base = document.createElement('canvas');
      base.width = Math.max(1, Math.round(img.naturalWidth * k)); base.height = Math.max(1, Math.round(img.naturalHeight * k));
      base.getContext('2d').drawImage(img, 0, 0, base.width, base.height);
      const P = Math.min(1200, Math.max(base.width, base.height));
      const padded = padCanvas(base, P);
      c.width = padded.width; c.height = padded.height;
      c.getContext('2d').drawImage(padded, 0, 0);
      const x = (P / base.width) * 100, y = (P / base.height) * 100;
      Object.assign(c.style, { left: -x + '%', top: -y + '%', width: 100 + 2 * x + '%', height: 100 + 2 * y + '%' });
    };
    img.src = url;
    return () => { on = false; };
  }, [url]);
  return <canvas ref={ref} className="scan-edge" aria-hidden="true" />;
}

const f1 = (v) => Math.round(v * 10) / 10;

// A pair line l -> r that would cross the midline A -> B is cut into two pieces with a small gap around the crossing,
// so the dashed pair lines never form a "+" with the midline. Works in any coordinate system (gap in the same units).
function gapSegments(l, r, A, B, gap) {
  const bx = B.x - A.x, by = B.y - A.y, bl = Math.hypot(bx, by) || 1;
  const dl = (bx * (l.y - A.y) - by * (l.x - A.x)) / bl, dr = (bx * (r.y - A.y) - by * (r.x - A.x)) / bl;
  if (dl * dr >= 0) return [[l.x, l.y, r.x, r.y]];
  const t = dl / (dl - dr), len = Math.hypot(r.x - l.x, r.y - l.y) || 1;
  const t0 = Math.max(0, t - gap / len), t1 = Math.min(1, t + gap / len);
  const at = (u) => [l.x + (r.x - l.x) * u, l.y + (r.y - l.y) * u];
  return [[l.x, l.y, ...at(t0)], [...at(t1), r.x, r.y]];
}

// vector layers of one world (coordinates are pixels of that world's photo)
function Layers({ world, info, late, tl, scan }) {
  const { w, h, box } = world;
  const unit = Math.max(box ? box.w * w : w * 0.3, box ? box.h * h : h * 0.3);
  const r = unit * 0.0075, pts = info && info.pts, eyes = info && info.eyes;
  const plan = late && scan && scan.plan, mask = late && scan && scan.mask;
  let eye = null;
  if (eyes && tl >= TL.human) {
    const [a, b] = eyes, dx = b[0] - a[0], dy = b[1] - a[1];
    eye = [a[0] - dx * 0.55, a[1] - dy * 0.55, b[0] + dx * 0.55, b[1] + dy * 0.55];
  }
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {pts && (
        <g className="sv-dots">
          {Array.from({ length: pts.length / 2 }, (_, i) => (
            <circle key={i} cx={pts[2 * i]} cy={pts[2 * i + 1]} r={r} style={{ animationDelay: f1((pts[2 * i + 1] / h) * 900) + 'ms' }} />
          ))}
        </g>
      )}
      {eye && <line className="sv-eye" x1={f1(eye[0])} y1={f1(eye[1])} x2={f1(eye[2])} y2={f1(eye[3])} vectorEffect="non-scaling-stroke" />}
      {mask && tl >= TL.mask && mask.outline.length > 2 && (
        <g>
          <path className="sv-mask-fill" d={'M' + mask.outline.map((p) => p[0] + ' ' + p[1]).join('L') + 'Z'} />
          <path className="sv-mask" pathLength="1" d={'M' + mask.outline.map((p) => p[0] + ' ' + p[1]).join('L') + 'Z'} vectorEffect="non-scaling-stroke" />
        </g>
      )}
      {plan && tl >= TL.mid && (
        <g>
          {plan.pins.map((p, i) => (
            <g key={i} className="sv-pair" style={{ animationDelay: 500 + i * 55 + 'ms' }}>
              {gapSegments(p.l, p.r, plan.mid.A, plan.mid.B, unit * 0.014).map((g, k) => <line key={k} x1={f1(g[0])} y1={f1(g[1])} x2={f1(g[2])} y2={f1(g[3])} vectorEffect="non-scaling-stroke" />)}
              <circle cx={p.l.x} cy={p.l.y} r={r * 1.7} /><circle cx={p.r.x} cy={p.r.y} r={r * 1.7} />
            </g>
          ))}
          <line className="sv-mid" pathLength="1" x1={f1(plan.mid.A.x)} y1={f1(plan.mid.A.y)} x2={f1(plan.mid.B.x)} y2={f1(plan.mid.B.y)} vectorEffect="non-scaling-stroke" />
        </g>
      )}
    </svg>
  );
}

// same face box the scanner locks on to (min / max of the landmarks, as fractions of the photo)
function faceBox(lm, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return { cx: (x0 + x1) / 2 / W, cy: (y0 + y1) / 2 / H, w: (x1 - x0) / W, h: (y1 - y0) / H };
}

export default function ScanFrame({ mode, src, pct = 0, tl = -1, scan = null, onMatch, analysis, session, regions, colorOf, label, view = 'points', flip = false }) {
  const cv = useRef(null);
  const padRef = useRef(null);
  const [nat, setNat] = useState(null);

  // results: drawn on one canvas with the SAME framing and photo tone as the scanner
  useEffect(() => {
    if (mode !== 'done' || !analysis || !session || !cv.current) return undefined;
    const canvas = cv.current, SIZE = 520, dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = SIZE * dpr; canvas.height = SIZE * dpr;
    const ctx = canvas.getContext('2d');
    const W = analysis.width, H = analysis.height, box = faceBox(analysis.lm, W, H);
    const fr = framing({ w: W, h: H }, box);
    const side = (W / fr.W) * 100, x0 = (-fr.left / 100) * side, y0 = (-fr.top / 100) * side;
    const k = (SIZE * dpr) / side, X = (p) => (p.x - x0) * k, Y = (p) => (p.y - y0) * k;
    // photo grown by an edge-replicated border: a crop that overhangs the photo never shows black
    const P = Math.min(1200, Math.ceil(side / 2));
    if (!padRef.current || padRef.current.src !== analysis.canvas || padRef.current.P !== P) padRef.current = { src: analysis.canvas, P, canvas: padCanvas(analysis.canvas, P) };
    const padded = padRef.current.canvas, m = session.mid;

    const pins = session.pins.filter((p) => p.enabled);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0, matchSent = false;
    const t0 = performance.now(), DUR = reduce || view !== 'points' ? 1 : 1500;
    const draw = (tt) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.beginPath(); ctx.arc(canvas.width / 2, canvas.height / 2, canvas.width / 2, 0, Math.PI * 2); ctx.clip();
      ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.save(); ctx.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
      ctx.filter = 'grayscale(.3) contrast(1.08) brightness(.92)';        // same tone as the scanning photo
      if (view === 'left') drawHalfComposite(ctx, padded, m, +1, P);
      else if (view === 'right') drawHalfComposite(ctx, padded, m, -1, P);
      else ctx.drawImage(padded, -P, -P);
      ctx.restore();
      if (view === 'mask' && analysis.maskUsable) {
        ctx.fillStyle = 'rgba(6,6,8,.62)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        const n = Math.min(720, canvas.width), off = document.createElement('canvas'); off.width = n; off.height = n;
        const ov = maskSymmetryOverlay(analysis.confidenceFilteredMask, analysis.validity, W, H, m, x0, y0, side, n);
        off.getContext('2d').putImageData(ov.image, 0, 0);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
        if (onMatch && !matchSent) { matchSent = true; onMatch(ov.match); }
      }
      // midline
      const mt = Math.min(1, tt * 2.2);
      ctx.strokeStyle = '#dc143c'; ctx.lineWidth = 2.4 * dpr; ctx.shadowColor = 'rgba(220,20,60,.95)'; ctx.shadowBlur = 8 * dpr;
      ctx.beginPath(); ctx.moveTo(X(m.A), Y(m.A)); ctx.lineTo(X(m.A) + (X(m.B) - X(m.A)) * mt, Y(m.A) + (Y(m.B) - Y(m.A)) * mt); ctx.stroke();
      ctx.shadowBlur = 0;
      // points view: only the feature points, coloured green / yellow / red by how well that feature matches
      if (view === 'points') pins.forEach((p, i) => {
        const a = Math.max(0, Math.min(1, (tt - 0.25 - (i / pins.length) * 0.6) * 6));
        if (a <= 0) return;
        ctx.globalAlpha = a;
        for (const q of [p.l, p.r]) {
          ctx.fillStyle = '#0b0b0d'; ctx.beginPath(); ctx.arc(X(q), Y(q), 5.4 * dpr, 0, 7); ctx.fill();
          ctx.fillStyle = colorOf(regions[p.region]); ctx.beginPath(); ctx.arc(X(q), Y(q), 3.8 * dpr, 0, 7); ctx.fill();
        }
        ctx.globalAlpha = 1;
      });
      ctx.restore();
    };
    const step = (now) => { const tt = Math.min(1, (now - t0) / DUR); draw(tt); if (tt < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [mode, analysis, session, regions, colorOf, view, onMatch]);

  // ── scan mode: worlds = photo + its vector layers, placed so the face fills the disc ──
  let w0 = null, w1 = null, fr0 = null, fr1 = null, info0 = null, info1 = null;
  if (mode === 'scan' && scan) {
    const F = scan.face, L = scan.level, showL = !!L && tl >= TL.level;
    w0 = F ? { w: F.w, h: F.h, box: F.box } : nat ? { w: nat.w, h: nat.h, box: null } : null;
    w1 = showL && L.url ? { w: L.w, h: L.h, box: L.box } : null;
    fr0 = w0 && framing(w0, w0.box); fr1 = w1 && framing(w1, w1.box);
    info0 = showL && !w1 ? L : F; info1 = L;
  }
  const origin = (b) => (b ? `${f1(b.cx * 100)}% ${f1(b.cy * 100)}%` : '50% 50%');

  return (
    <div className={'scan scan-' + mode} role="img" aria-label={label}>
      <div className="scan-disc">
        {mode === 'scan' ? (
          <>
            {/* always behind everything: the frame is never left with empty (black) parts while the sharp fill is being prepared */}
            {src && <img className="scan-backdrop" src={src} alt="" aria-hidden="true" draggable="false" />}
            <div className={'scan-world w0' + (w1 ? ' gone' : '')} style={fr0 ? { left: fr0.left + '%', top: fr0.top + '%', width: fr0.W + '%', height: fr0.H + '%' } : { opacity: 0 }}>
              <EdgeFill url={src} />
              <img src={src} alt="" draggable="false" onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
              {w0 && info0 && <Layers world={w0} info={info0} late={!w1} tl={tl} scan={scan} />}
            </div>
            {w1 && fr1 && (
              <div className="scan-world w1" style={{ left: fr1.left + '%', top: fr1.top + '%', width: fr1.W + '%', height: fr1.H + '%', '--spin': f1(scan.level.spin) + 'deg', transformOrigin: origin(w1.box) }}>
                <EdgeFill url={scan.level.url} />
                <img src={scan.level.url} alt="" draggable="false" />
                <Layers world={w1} info={info1} late tl={tl} scan={scan} />
              </div>
            )}
          </>
        ) : <canvas ref={cv} className={flip ? 'flip' : ''} />}
      </div>
      <i className="scan-ring r1" /><i className="scan-ring r2" />
      {mode === 'scan' && (
        <svg className="scan-progress" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="scan-ember" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#ffd9a8" /><stop offset=".45" stopColor="#ff6a3d" /><stop offset="1" stopColor="#b3122f" />
            </linearGradient>
          </defs>
          <circle className="trk" cx="50" cy="50" r="48" />
          <circle className="bar" cx="50" cy="50" r="48" pathLength="100" strokeDasharray={Math.max(0.5, Math.min(100, pct)) + ' 100'} transform="rotate(-90 50 50)" />
        </svg>
      )}
      <i className="scan-tick" style={{ '--n': 0 }} /><i className="scan-tick" style={{ '--n': 1 }} /><i className="scan-tick" style={{ '--n': 2 }} /><i className="scan-tick" style={{ '--n': 3 }} />
      {mode === 'scan' && <b className="scan-pct" dir="ltr">{Math.round(pct)}%</b>}
    </div>
  );
}
export { ORDER };
