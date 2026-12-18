import { useEffect, useRef, useState } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import { combine, maskBBox, maskIoU, reflectPoint, scorePins, searchMidline } from '../symmetry/math.js';

/*
  Layered canvas editor.
    .sym-base  roll-corrected photo (drawn once)
    .sym-mask  face-skin mask, translucent (edited by the brush / eraser, only the touched rectangle is repainted)
    .sym-ui    midline, symmetry pins, offset vectors, brush cursor (redrawn on demand)
    .sym-loupe corner magnifier while a pin / midline handle is dragged or a brush stroke is drawn
  Everything lives in image pixels (analysis.width x analysis.height); CSS scales the canvases.
  Any change (stroke, midline move, pin drag, pose-compensation toggle) marks the state dirty and, at the next animation
  frame, the score is recomputed and sent up through onChange(snapshot).

  Hit-test / drawing sizes are given in SCREEN pixels and converted with k = image px per screen px.
*/
const MAX_TILT_DEG = 12;
const UNDO_LIMIT = 12;
const LOUPE = 264;            // internal loupe size (css 132, 2x for sharpness)
const LOUPE_SRC = 40;         // loupe shows a 40 x 40 image-pixel window = pixel-level control
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pt = (p) => ({ x: p.x, y: p.y });
const clonePins = (pins) => pins.map((p) => ({ ...p, l: pt(p.l), r: pt(p.r) }));

const I = {
  move: <path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />,
  brush: <path d="M18 3l3 3-9.5 9.5-3-3L18 3zM8.5 12.5C6 12.5 4.5 14 4.5 16.5c0 1.5-1 2.5-2 3 3 1 7 .5 8.5-2" />,
  erase: <path d="M20 20H9L3.5 14.5a2 2 0 0 1 0-2.8L13 2.2a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L12 19M7 10l7 7" />,
  undo: <path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />,
  fit: <path d="M12 3v18M7 8l-4 4 4 4M17 8l4 4-4 4" />,
  reset: <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />,
};
const Ic = ({ d }) => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{I[d]}</svg>
);

export default function SymmetryEditor({ analysis, session, onChange }) {
  const { t, lang } = useLang();
  const W = analysis.width, H = analysis.height;
  const baseRef = useRef(null), maskRef = useRef(null), uiRef = useRef(null), loupeRef = useRef(null);
  const S = useRef(null);                              // all mutable editor state (no React re-render per pointer move)
  const onChangeRef = useRef(onChange); onChangeRef.current = onChange;

  const [tool, setTool] = useState('move');
  const [brush, setBrush] = useState(() => Math.round(clamp(W * 0.035, 8, 60)));
  const [layers, setLayers] = useState({ mask: true, mid: true, pins: true, vec: true });
  const [comp, setComp] = useState(session.compDefault);
  const [canUndo, setCanUndo] = useState(false);
  const [live, setLive] = useState(null);
  const num = (v) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }));

  // ───────────── build the editor once per photo ─────────────
  useEffect(() => {
    const base = baseRef.current, maskCv = maskRef.current, ui = uiRef.current, loupe = loupeRef.current;
    base.width = W; base.height = H; maskCv.width = W; maskCv.height = H; ui.width = W; ui.height = H;
    base.getContext('2d').drawImage(analysis.canvas, 0, 0);
    const mctx = maskCv.getContext('2d'), uctx = ui.getContext('2d'), lctx = loupe.getContext('2d');
    const img = mctx.createImageData(W, H);
    const d = img.data;
    for (let p = 0; p < W * H; p++) { d[p * 4] = 220; d[p * 4 + 1] = 20; d[p * 4 + 2] = 60; }

    const st = {
      mask: Uint8Array.from(session.mask), pins: clonePins(session.pins),
      mid: { A: pt(session.mid.A), B: pt(session.mid.B) },
      undo: [], drag: null, ptr: null, raf: 0, dMask: true, dMid: true, iou: 0, count: 0, bbox: null,
      tool, brush, layers, comp, snap: null, lastEmit: 0, emitT: 0,
    };
    S.current = st;

    const paintAll = () => {
      let n = 0;
      for (let p = 0; p < W * H; p++) { const v = st.mask[p]; d[p * 4 + 3] = v ? 255 : 0; n += v; }
      mctx.putImageData(img, 0, 0);
      st.count = n; st.bbox = maskBBox(st.mask, W, H); st.dMask = true;
    };
    paintAll();

    const scale = () => { const r = ui.getBoundingClientRect(); return r.width ? W / r.width : 1; };   // image px per screen px

    // ── painting ──
    const stamp = (x, y, val) => {
      const r = st.brush / 2, r2 = r * r;
      const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(W - 1, Math.ceil(x + r));
      const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(H - 1, Math.ceil(y + r));
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
        const dx = xx + 0.5 - x, dy = yy + 0.5 - y;
        if (dx * dx + dy * dy > r2) continue;
        const p = yy * W + xx;
        if (st.mask[p] !== val) { st.mask[p] = val; st.count += val ? 1 : -1; d[p * 4 + 3] = val ? 255 : 0; }
      }
      if (x1 >= x0 && y1 >= y0) mctx.putImageData(img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
      if (val) {
        if (!st.bbox) st.bbox = { x0, y0, x1, y1 };
        else { st.bbox.x0 = Math.min(st.bbox.x0, x0); st.bbox.y0 = Math.min(st.bbox.y0, y0); st.bbox.x1 = Math.max(st.bbox.x1, x1); st.bbox.y1 = Math.max(st.bbox.y1, y1); }
      }
      st.dMask = true;
    };
    const stroke = (a, b, val) => {
      const dist = Math.hypot(b.x - a.x, b.y - a.y), step = Math.max(1, st.brush / 4), n = Math.max(1, Math.ceil(dist / step));
      for (let i = 1; i <= n; i++) stamp(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, val);
    };

    // ── compute + draw ──
    const emit = (snap) => {
      st.snap = snap;
      const now = performance.now();
      if (now - st.lastEmit > 80) { st.lastEmit = now; onChangeRef.current(snap); setLive({ mask: snap.maskScore, pins: snap.pinsScore }); }
      else if (!st.emitT) st.emitT = setTimeout(() => { st.emitT = 0; st.lastEmit = performance.now(); onChangeRef.current(st.snap); setLive({ mask: st.snap.maskScore, pins: st.snap.pinsScore }); }, 90);
    };

    const drawUI = (k) => {
      uctx.clearRect(0, 0, W, H);
      const { A, B } = st.mid;
      if (st.layers.vec || st.layers.pins) {
        for (const p of st.pins) {
          const g = reflectPoint(p.l, A, B);
          if (st.layers.vec) {
            uctx.strokeStyle = '#f0b90b'; uctx.lineWidth = 2 * k; uctx.beginPath(); uctx.moveTo(g.x, g.y); uctx.lineTo(p.r.x, p.r.y); uctx.stroke();
            uctx.strokeStyle = 'rgba(237,237,240,.9)'; uctx.lineWidth = 1.4 * k; uctx.setLineDash([3 * k, 3 * k]);
            uctx.beginPath(); uctx.arc(g.x, g.y, 4.5 * k, 0, 6.2832); uctx.stroke(); uctx.setLineDash([]);
          }
        }
      }
      if (st.layers.mid) {
        uctx.save();
        uctx.shadowColor = 'rgba(220,20,60,.9)'; uctx.shadowBlur = 8 * k;
        uctx.strokeStyle = '#ff2d55'; uctx.lineWidth = 1.8 * k; uctx.beginPath(); uctx.moveTo(A.x, A.y); uctx.lineTo(B.x, B.y); uctx.stroke();
        uctx.restore();
        uctx.fillStyle = '#dc143c'; uctx.strokeStyle = '#fff'; uctx.lineWidth = 1.5 * k;
        for (const q of [A, B]) { uctx.beginPath(); uctx.arc(q.x, q.y, 7 * k, 0, 6.2832); uctx.fill(); uctx.stroke(); }
        const c = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };                       // centre handle = move the whole line
        uctx.beginPath(); uctx.arc(c.x, c.y, 10 * k, 0, 6.2832); uctx.fill(); uctx.stroke();
        uctx.strokeStyle = '#fff'; uctx.lineWidth = 1.6 * k; uctx.beginPath();
        uctx.moveTo(c.x - 5 * k, c.y); uctx.lineTo(c.x + 5 * k, c.y); uctx.moveTo(c.x - 5 * k, c.y); uctx.lineTo(c.x - 2.5 * k, c.y - 2.5 * k);
        uctx.moveTo(c.x - 5 * k, c.y); uctx.lineTo(c.x - 2.5 * k, c.y + 2.5 * k); uctx.moveTo(c.x + 5 * k, c.y); uctx.lineTo(c.x + 2.5 * k, c.y - 2.5 * k);
        uctx.moveTo(c.x + 5 * k, c.y); uctx.lineTo(c.x + 2.5 * k, c.y + 2.5 * k); uctx.stroke();
      }
      if (st.layers.pins) {
        for (const p of st.pins) {
          for (const [q, fill] of [[p.l, '#ededf0'], [p.r, '#dc143c']]) {
            uctx.beginPath(); uctx.arc(q.x, q.y, 4.2 * k, 0, 6.2832);
            uctx.fillStyle = fill; uctx.fill(); uctx.strokeStyle = 'rgba(0,0,0,.85)'; uctx.lineWidth = 1.3 * k; uctx.stroke();
          }
        }
      }
      if ((st.tool === 'brush' || st.tool === 'erase') && st.ptr) {
        uctx.beginPath(); uctx.arc(st.ptr.x, st.ptr.y, st.brush / 2, 0, 6.2832);
        uctx.strokeStyle = st.tool === 'brush' ? '#fff' : '#f0b90b'; uctx.lineWidth = 1.5 * k; uctx.stroke();
      }
    };

    const drawLoupe = () => {
      const dr = st.drag;
      if (!dr || !dr.focus) { loupe.style.display = 'none'; return; }
      loupe.style.display = 'block';
      const f = dr.focus, sx = f.x - LOUPE_SRC / 2, sy = f.y - LOUPE_SRC / 2, sc = LOUPE / LOUPE_SRC;
      lctx.imageSmoothingEnabled = false;
      lctx.fillStyle = '#000'; lctx.fillRect(0, 0, LOUPE, LOUPE);
      lctx.drawImage(base, sx, sy, LOUPE_SRC, LOUPE_SRC, 0, 0, LOUPE, LOUPE);
      if (st.layers.mask) { lctx.globalAlpha = 0.5; lctx.drawImage(maskCv, sx, sy, LOUPE_SRC, LOUPE_SRC, 0, 0, LOUPE, LOUPE); lctx.globalAlpha = 1; }
      const m = (q) => [(q.x - sx) * sc, (q.y - sy) * sc];
      if (st.layers.mid) { lctx.strokeStyle = '#ff2d55'; lctx.lineWidth = 2; lctx.beginPath(); lctx.moveTo(...m(st.mid.A)); lctx.lineTo(...m(st.mid.B)); lctx.stroke(); }
      if (st.layers.pins) for (const p of st.pins) for (const q of [p.l, p.r]) {
        if (Math.abs(q.x - f.x) > LOUPE_SRC / 2 || Math.abs(q.y - f.y) > LOUPE_SRC / 2) continue;
        lctx.beginPath(); lctx.arc(...m(q), 5, 0, 6.2832); lctx.strokeStyle = '#fff'; lctx.lineWidth = 2; lctx.stroke();
      }
      if (dr.kind === 'paint') { lctx.beginPath(); lctx.arc(LOUPE / 2, LOUPE / 2, (st.brush / 2) * sc, 0, 6.2832); lctx.strokeStyle = st.tool === 'brush' ? '#fff' : '#f0b90b'; lctx.lineWidth = 2; lctx.stroke(); }
      lctx.strokeStyle = 'rgba(255,255,255,.95)'; lctx.lineWidth = 1;                // crosshair
      lctx.beginPath(); lctx.moveTo(LOUPE / 2, LOUPE / 2 - 16); lctx.lineTo(LOUPE / 2, LOUPE / 2 - 4); lctx.moveTo(LOUPE / 2, LOUPE / 2 + 4); lctx.lineTo(LOUPE / 2, LOUPE / 2 + 16);
      lctx.moveTo(LOUPE / 2 - 16, LOUPE / 2); lctx.lineTo(LOUPE / 2 - 4, LOUPE / 2); lctx.moveTo(LOUPE / 2 + 4, LOUPE / 2); lctx.lineTo(LOUPE / 2 + 16, LOUPE / 2); lctx.stroke();
      // keep the loupe out from under the finger / cursor: top-left by default, top-right when the point is near that corner
      const side = dr.screen && dr.screen.sx < 170 && dr.screen.sy < 170 ? 'right' : 'left';
      loupe.style.left = side === 'left' ? '8px' : 'auto'; loupe.style.right = side === 'right' ? '8px' : 'auto';
    };

    const frame = () => {
      st.raf = 0;
      if (st.dMask || st.dMid) { st.iou = st.bbox ? maskIoU(st.mask, W, H, st.mid.A, st.mid.B, st.bbox) : 0; st.dMask = st.dMid = false; }
      const pinRes = scorePins(st.pins, st.mid.A, st.mid.B, st.comp);
      const usable = st.count > W * H * 0.01;
      const res = combine(pinRes, usable ? st.iou : null);
      res.vecs = st.pins.map((p) => ({ id: p.id, region: p.region, l: p.l, r: p.r, refl: reflectPoint(p.l, st.mid.A, st.mid.B) }));
      res.mid = { A: pt(st.mid.A), B: pt(st.mid.B) };
      res.comp = st.comp; res.maskUsable = usable;
      drawUI(scale()); drawLoupe(); emit(res);
    };
    const schedule = () => { if (!st.raf) st.raf = requestAnimationFrame(frame); };
    st.schedule = schedule;

    // ── pointer ──
    const pos = (e) => {
      const r = ui.getBoundingClientRect();
      return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height, sx: e.clientX - r.left, sy: e.clientY - r.top };
    };
    const hit = (p) => {
      const k = scale(), R = 16 * k, { A, B } = st.mid;
      let best = null, bd = R;
      if (st.layers.pins) st.pins.forEach((pin, i) => ['r', 'l'].forEach((side) => {
        const q = pin[side], dd = Math.hypot(q.x - p.x, q.y - p.y);
        if (dd < bd) { bd = dd; best = { kind: 'pin', i, side, off: { x: q.x - p.x, y: q.y - p.y } }; }
      }));
      if (best) return best;
      if (st.layers.mid) {
        const c = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
        if (Math.hypot(A.x - p.x, A.y - p.y) < R) return { kind: 'midA', off: { x: A.x - p.x, y: 0 } };
        if (Math.hypot(B.x - p.x, B.y - p.y) < R) return { kind: 'midB', off: { x: B.x - p.x, y: 0 } };
        if (Math.hypot(c.x - p.x, c.y - p.y) < R) return { kind: 'midC', start: p.x, A0: A.x, B0: B.x };
        // anywhere along the line: also translates it
        const vx = B.x - A.x, vy = B.y - A.y, tt = clamp(((p.x - A.x) * vx + (p.y - A.y) * vy) / (vx * vx + vy * vy || 1), 0, 1);
        if (Math.hypot(A.x + tt * vx - p.x, A.y + tt * vy - p.y) < 9 * k) return { kind: 'midC', start: p.x, A0: A.x, B0: B.x };
      }
      return null;
    };
    const limitTilt = (moved) => {                      // keep the tilt within ±MAX_TILT_DEG
      const lim = Math.tan((MAX_TILT_DEG * Math.PI) / 180) * (st.mid.B.y - st.mid.A.y);
      const other = moved === 'A' ? st.mid.B : st.mid.A, me = moved === 'A' ? st.mid.A : st.mid.B;
      me.x = clamp(me.x, other.x - lim, other.x + lim);
    };

    st.onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const p = pos(e);
      if (st.tool === 'brush' || st.tool === 'erase') {
        st.undo.push(st.mask.slice()); if (st.undo.length > UNDO_LIMIT) st.undo.shift(); setCanUndo(true);
        const val = st.tool === 'brush' ? 1 : 0;
        st.drag = { kind: 'paint', val, last: p, focus: p, screen: p };
        stamp(p.x, p.y, val);
      } else {
        const h = hit(p);
        if (!h) return;
        st.drag = { ...h, focus: p, screen: p };
      }
      st.ptr = p;
      try { ui.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault(); schedule();
    };
    st.onMove = (e) => {
      const p = pos(e); st.ptr = p;
      const dr = st.drag;
      if (!dr) {
        ui.style.cursor = st.tool !== 'move' ? 'none' : hit(p) ? 'grab' : 'default';
        if (st.tool !== 'move') schedule();
        return;
      }
      dr.screen = p;
      const px = clamp(p.x, 0, W), py = clamp(p.y, 0, H);
      if (dr.kind === 'paint') { stroke(dr.last, p, dr.val); dr.last = p; dr.focus = p; }
      else if (dr.kind === 'pin') {
        const q = st.pins[dr.i][dr.side]; q.x = clamp(px + dr.off.x, 0, W); q.y = clamp(py + dr.off.y, 0, H); dr.focus = pt(q);
      } else if (dr.kind === 'midA') { st.mid.A.x = clamp(px + dr.off.x, 0, W); limitTilt('A'); st.dMid = true; dr.focus = { x: st.mid.A.x, y: clamp(py, st.mid.A.y, st.mid.A.y) }; }
      else if (dr.kind === 'midB') { st.mid.B.x = clamp(px + dr.off.x, 0, W); limitTilt('B'); st.dMid = true; dr.focus = pt(st.mid.B); }
      else if (dr.kind === 'midC') {
        const dx = px - dr.start; st.mid.A.x = dr.A0 + dx; st.mid.B.x = dr.B0 + dx; st.dMid = true;
        dr.focus = { x: (st.mid.A.x + st.mid.B.x) / 2, y: clamp(py, st.mid.A.y, st.mid.B.y) };
      }
      e.preventDefault(); schedule();
    };
    st.onUp = (e) => {
      if (!st.drag) return;
      st.drag = null;
      try { ui.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      schedule();
      // flush the exact final numbers right away (the throttled stream may be a few ms behind)
      setTimeout(() => { if (st.snap) { onChangeRef.current(st.snap); setLive({ mask: st.snap.maskScore, pins: st.snap.pinsScore }); } }, 30);
    };
    st.onLeave = () => { if (!st.drag) { st.ptr = null; schedule(); } };

    // ── buttons ──
    st.undoFn = () => {
      const prev = st.undo.pop(); if (!prev) return;
      st.mask = prev; paintAll(); setCanUndo(st.undo.length > 0); schedule();
    };
    st.refit = () => {
      const r = searchMidline(st.mask, W, H, (st.mid.A.x + st.mid.B.x) / 2, st.mid.A.y, st.mid.B.y, { range: 15, step: 0.5 });
      st.mid.A.x = st.mid.B.x = r.x; st.dMid = true; schedule();
    };
    st.resetFn = () => {
      st.mask = Uint8Array.from(session.mask); st.pins = clonePins(session.pins);
      st.mid = { A: pt(session.mid.A), B: pt(session.mid.B) }; st.undo = []; setCanUndo(false); setComp(session.compDefault);
      paintAll(); st.dMid = true; schedule();
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro) ro.observe(ui);
    schedule();
    return () => {
      cancelAnimationFrame(st.raf); clearTimeout(st.emitT); if (ro) ro.disconnect();
      if (S.current === st) S.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, session]);

  // mirror the toolbar state into the editor and recompute
  useEffect(() => {
    const st = S.current; if (!st) return;
    st.tool = tool; st.brush = brush; st.layers = layers; st.comp = comp;
    if (uiRef.current) uiRef.current.style.cursor = tool === 'move' ? 'default' : 'none';
    st.schedule();
  }, [tool, brush, layers, comp]);

  const ev = (name) => (e) => S.current && S.current[name](e);
  const toggle = (k) => setLayers((l) => ({ ...l, [k]: !l[k] }));
  const act = (name) => () => S.current && S.current[name]();

  return (
    <div className="sym-editor">
      <div className="sym-stage-col">
        <div className="sym-stage" style={{ aspectRatio: `${W} / ${H}`, maxWidth: `min(100%, calc(72vh * ${W / H}))` }}>
          <canvas ref={baseRef} className="sym-cv" />
          <canvas ref={maskRef} className="sym-cv sym-mask" style={{ display: layers.mask ? 'block' : 'none' }} />
          <canvas ref={uiRef} className="sym-cv sym-ui" onPointerDown={ev('onDown')} onPointerMove={ev('onMove')} onPointerUp={ev('onUp')} onPointerCancel={ev('onUp')} onPointerLeave={ev('onLeave')} />
          <canvas ref={loupeRef} className="sym-loupe" width={LOUPE} height={LOUPE} aria-hidden="true" />
        </div>
        <p className="muted small sym-tip">{t('sym.editor.tip')}</p>
      </div>

      <aside className="sym-tools">
        <div className="sym-tool-group" role="group" aria-label={t('sym.tools')}>
          {[['move', t('sym.tool.move')], ['brush', t('sym.tool.brush')], ['erase', t('sym.tool.erase')]].map(([id, label]) => (
            <button key={id} type="button" className={'sym-tool' + (tool === id ? ' on' : '')} aria-pressed={tool === id} onClick={() => setTool(id)}>
              <Ic d={id === 'erase' ? 'erase' : id} /><span>{label}</span>
            </button>
          ))}
        </div>

        <label className={'sym-range' + (tool === 'move' ? ' dim' : '')}>
          <span>{t('sym.brush.size')} <b>{brush}</b></span>
          <input type="range" min="4" max="120" value={brush} onChange={(e) => setBrush(+e.target.value)} />
        </label>

        <div className="sym-layers">
          <span className="sym-label">{t('sym.layers')}</span>
          {[['mask', 'sym.layer.mask'], ['mid', 'sym.layer.mid'], ['pins', 'sym.layer.pins'], ['vec', 'sym.layer.vec']].map(([k, key]) => (
            <label key={k} className="sym-check"><input type="checkbox" checked={layers[k]} onChange={() => toggle(k)} /><span>{t(key)}</span></label>
          ))}
        </div>

        {session.compAvailable && (
          <label className="sym-check sym-comp">
            <input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} />
            <span>{t('sym.comp')}<small className="muted">{t('sym.comp.hint')}</small></span>
          </label>
        )}

        <div className="sym-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('undoFn')} disabled={!canUndo}><Ic d="undo" />{t('sym.undo')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('refit')}><Ic d="fit" />{t('sym.refit')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('resetFn')}><Ic d="reset" />{t('sym.reset')}</button>
        </div>

        <div className="sym-live" aria-live="off">
          <div><span>{t('sym.live.mask')}</span><b>{num(live && live.mask)}%</b></div>
          <div><span>{t('sym.live.pins')}</span><b>{num(live && live.pins)}%</b></div>
        </div>
      </aside>
    </div>
  );
}
