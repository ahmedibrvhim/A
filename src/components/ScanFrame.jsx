import { useEffect, useRef, useState } from 'react';
import { drawHalfComposite, padCanvas } from '../symmetry/composite.js';
import { mirroredLoops } from '../symmetry/mismatch.js';
import { FACE_OVAL, FEATURES } from '../symmetry/features.js';

/*
  Circular scanner frame.
    mode="scan"  the uploaded photo inside a ring (a progress ring around it; no sweep / scan line). The scan is a TIMELINE (tl = 0..1) that shows every
                 real step of the analysis:
                   0.00  human check
                   0.20  head tilt: the eye line is drawn (as the photo was taken)
                   0.30  levelling: the straightened photo spins from its original tilt to level
                   0.52  landmark dots appear on the face
                   0.66  the face outline (segmentation mask) is traced
                   0.82  the midline is drawn and every mirror pair is linked
                 The photo first fits the circle, then glides so the FACE fills it (`scan.face`), 
    mode="done"  points (midline + joined coloured points) / mask (head + feature outlines) / left / right / flip (plain mirrored photo), same framing as the scan. Outside the photo repeats the
                 nearest edge pixel (never black).
  props: src (object URL), pct, tl, scan {face, level, mask, plan}, analysis + session + regions (done), colorOf, view
*/
const ORDER = ['brows', 'eyes', 'nose', 'cheeks', 'mouth', 'jaw', 'chin'];
export const TL = { tilt: 0.2, level: 0.3, dots: 0.52, mask: 0.66, mid: 0.82 };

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

// smooth closed curve through the points (Catmull-Rom), points as [x, y] canvas pixels
function smoothPath(pts) {
  const p = new Path2D(), n = pts.length;
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n], d = pts[(i + 2) % n];
    p.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  p.closePath();
  return p;
}

// mask view: the head is outlined first, then every scored feature in its own colour, one after another (tt = 0..1)
// the midline, each feature's mirror image (dashed) and, in white, the parts with no partner on the other side
function drawMirror(ctx, analysis, mid, X, Y, alpha, dpr) {
  if (alpha <= 0) return;
  const path = (loops) => { const p = new Path2D(); loops.forEach((l) => p.addPath(smoothPath(l.map(([x, y]) => [X({ x }), Y({ y })])))); return p; };
  const diff = document.createElement('canvas'); diff.width = ctx.canvas.width; diff.height = ctx.canvas.height;
  const d = diff.getContext('2d');
  ctx.save(); ctx.globalAlpha = alpha;
  for (const f of FEATURES) {
    const { own, mirror } = mirroredLoops(analysis, f, mid), a = path(own), b = path(mirror);
    d.globalCompositeOperation = 'source-over'; d.clearRect(0, 0, diff.width, diff.height);
    d.fillStyle = 'rgba(255,255,255,.75)'; d.fill(a);
    d.globalCompositeOperation = 'destination-out'; d.fillStyle = '#000'; d.fill(b);
    ctx.drawImage(diff, 0, 0);
    ctx.setLineDash([3 * dpr, 3 * dpr]); ctx.strokeStyle = '#fff'; ctx.lineWidth = dpr; ctx.stroke(b);
  }
  ctx.setLineDash([]); ctx.strokeStyle = '#dc143c'; ctx.lineWidth = 2 * dpr;
  ctx.beginPath(); ctx.moveTo(X(mid.A), Y(mid.A)); ctx.lineTo(X(mid.B), Y(mid.B)); ctx.stroke();
  ctx.restore();
}

function drawSegments(ctx, analysis, X, Y, tt, dpr) {
  const lm = analysis.lm, at = (i) => [X(lm[i]), Y(lm[i])];
  const trace = (pts, part, color, width) => {                    // outline drawn progressively
    if (part <= 0) return;
    const n = Math.max(2, Math.ceil(pts.length * part));
    ctx.strokeStyle = color; ctx.lineWidth = width * dpr; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath(); pts.slice(0, n).forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
    if (part >= 1) ctx.closePath();
    ctx.stroke();
  };
  const head = analysis.headOutline ? analysis.headOutline.map(([x, y]) => [X({ x }), Y({ y })]) : FACE_OVAL.map(at);
  trace(head, Math.min(1, tt / 0.35), '#ffffff', 1.8);
  FEATURES.forEach((f, i) => {
    const a = Math.max(0, Math.min(1, (tt - 0.35 - i * 0.085) / 0.14));
    if (!a) return;
    const fine = analysis.featureLoops && analysis.featureLoops[f.id];
    for (const [j, loop] of f.loops.entries()) {
      const path = smoothPath(fine ? fine[j].map(([x, y]) => [X({ x }), Y({ y })]) : loop.map(at));
      ctx.globalAlpha = a * 0.3; ctx.fillStyle = f.color; ctx.fill(path);
      ctx.globalAlpha = a; ctx.strokeStyle = f.color; ctx.lineWidth = 1.6 * dpr; ctx.stroke(path);
    }
    ctx.globalAlpha = 1;
  });
}

// vector layers of one world (coordinates are pixels of that world's photo)
function Layers({ world, info, late, tl, scan }) {
  const { w, h, box } = world;
  const unit = Math.max(box ? box.w * w : w * 0.3, box ? box.h * h : h * 0.3);
  const r = unit * 0.011, pts = info && info.pts, eyes = info && info.eyes;
  const plan = late && scan && scan.plan, mask = late && scan && scan.mask;
  let eye = null;
  if (eyes && tl >= TL.tilt) {
    const [a, b] = eyes, dx = b[0] - a[0], dy = b[1] - a[1];
    eye = [a[0] - dx * 0.55, a[1] - dy * 0.55, b[0] + dx * 0.55, b[1] + dy * 0.55];
  }
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {pts && tl >= TL.dots && (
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
              <line x1={f1(p.l.x)} y1={f1(p.l.y)} x2={f1(p.r.x)} y2={f1(p.r.y)} vectorEffect="non-scaling-stroke" />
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

export default function ScanFrame({ mode, src, pct = 0, tl = -1, scan = null, analysis, session, regions, colorOf, label, view = 'points' }) {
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
    let raf = 0;
    const t0 = performance.now(), DUR = reduce ? 1 : view === 'points' ? 1500 : view === 'mask' ? 2600 : 1;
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
      if (view === 'mask') {
        ctx.fillStyle = 'rgba(6,6,8,.38)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        drawSegments(ctx, analysis, (p) => X(p), (p) => Y(p), tt, dpr);
        drawMirror(ctx, analysis, m, X, Y, (tt - 0.85) / 0.15, dpr);
      }
      // points view only: each pair joined by one unbroken line, the midline over it, then the points
      if (view === 'points') {
        const shown = (i) => Math.max(0, Math.min(1, (tt - 0.25 - (i / pins.length) * 0.6) * 6));
        ctx.lineWidth = 1.3 * dpr;
        pins.forEach((p, i) => {
          if (!shown(i)) return;
          ctx.globalAlpha = shown(i) * 0.85; ctx.strokeStyle = colorOf(regions[p.region]);
          ctx.beginPath(); ctx.moveTo(X(p.l), Y(p.l)); ctx.lineTo(X(p.r), Y(p.r)); ctx.stroke();
        });
        ctx.globalAlpha = 1;
        const mt = Math.min(1, tt * 2.2);
        ctx.strokeStyle = '#dc143c'; ctx.lineWidth = 2.4 * dpr; ctx.shadowColor = 'rgba(220,20,60,.95)'; ctx.shadowBlur = 8 * dpr;
        ctx.beginPath(); ctx.moveTo(X(m.A), Y(m.A)); ctx.lineTo(X(m.A) + (X(m.B) - X(m.A)) * mt, Y(m.A) + (Y(m.B) - Y(m.A)) * mt); ctx.stroke();
        ctx.shadowBlur = 0;
        pins.forEach((p, i) => {
          if (!shown(i)) return;
          ctx.globalAlpha = shown(i);
          for (const q of [p.l, p.r]) {
            ctx.fillStyle = '#0b0b0d'; ctx.beginPath(); ctx.arc(X(q), Y(q), 5.4 * dpr, 0, 7); ctx.fill();
            ctx.fillStyle = colorOf(regions[p.region]); ctx.beginPath(); ctx.arc(X(q), Y(q), 3.8 * dpr, 0, 7); ctx.fill();
          }
          ctx.globalAlpha = 1;
        });
      }
      ctx.restore();
    };
    const step = (now) => { const tt = Math.min(1, (now - t0) / DUR); draw(tt); if (tt < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [mode, analysis, session, regions, colorOf, view]);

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
        ) : <canvas ref={cv} className={view === 'flip' ? 'flip' : ''} />}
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
