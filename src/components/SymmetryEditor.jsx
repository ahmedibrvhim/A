import { useEffect, useRef, useState } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import { PIN_K, REGIONS, combine, maskBBox, maskSymmetry, reflectPoint, scorePins, searchMaskMidline } from '../symmetry/math.js';
import { MASK_CLAMP_FRAC } from '../symmetry/session.js';
import NoseView from './NoseView.jsx';
import { scoreFace } from '../symmetry/score.js';
import { FACE_PARTS, N_PARTS, P, PART_COLORS, PART_NAMES } from '../symmetry/parsing/classes.js';
import { faceAxis, measure } from '../symmetry/parsing/index.js';

/*
  Layered canvas editor v2.  Nothing in here imports MediaPipe: every edit only recomputes maths on buffers that already exist.

  Layers, bottom -> top (each is its own canvas, each can be switched off):
    base   roll-corrected photo                       bitmap, CSS-transformed for zoom / pan (pixelated when zoomed in)
    mask   effective face mask (userEditedMask)       bitmap
    edits  manual changes vs the auto mask            bitmap   teal = painted in, gold = erased, violet = uncertain (excluded from IoU)
    mid    anatomical midline  (primary, solid)       vector, high-DPI, redrawn with the view transform
    mmid   mask midline (optimised, dashed)           vector, high-DPI
    vec    error vectors (mirrored left pin -> right pin)   vector, high-DPI
    pins   symmetry pins + loupe-synced handles       vector, high-DPI
  + a transparent hit layer that owns the pointer, and the corner loupe (image-pixel window, same layers, same pins).

  Mask buffers: rawAutoMask / confidenceFilteredMask / validity come from the session (read-only). `userEditedMask` + its validity are the
  working copies owned here; strokes are copy-on-write so every history entry keeps an immutable buffer.
  History (Undo / Redo, Ctrl+Z / Ctrl+Shift+Z): mask strokes, pin drags, midline drags, mask-midline drags, pin include/exclude.
*/
const MAX_TILT_DEG = 12;
const HISTORY_LIMIT = 50;
const LOUPE = 264, LOUPE_SRC = 40;               // css 132px, shows a 40 x 40 image-pixel window
const MAX_ZOOM = 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pt = (p) => ({ x: p.x, y: p.y });
const EDITABLE = ['skin', 'brow', 'eye', 'glasses', 'ear', 'nose', 'inner', 'ulip', 'llip', 'neck', 'hair'];
const OUTSIDE = new Set([P.neck, P.hair, P.ear, P.glasses]);           // erasing these leaves background, erasing a face part leaves skin
const IS_FACE = new Set(FACE_PARTS);
const clonePins = (pins) => pins.map((p) => ({ ...p, l: pt(p.l), r: pt(p.r) }));

const I = {
  move: <path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />,
  brush: <path d="M18 3l3 3-9.5 9.5-3-3L18 3zM8.5 12.5C6 12.5 4.5 14 4.5 16.5c0 1.5-1 2.5-2 3 3 1 7 .5 8.5-2" />,
  erase: <path d="M20 20H9L3.5 14.5a2 2 0 0 1 0-2.8L13 2.2a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L12 19M7 10l7 7" />,
  pan: <path d="M8 13V5a1.5 1.5 0 0 1 3 0v6M11 10V3.5a1.5 1.5 0 0 1 3 0V11M14 10V5a1.5 1.5 0 0 1 3 0v8M8 13l-1.6-2.2a1.5 1.5 0 0 0-2.4 1.8L7 17a6 6 0 0 0 5 3h1a5 5 0 0 0 5-5v-2" />,
  undo: <path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />,
  redo: <path d="M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3" />,
  fit: <path d="M12 3v18M7 8l-4 4 4 4M17 8l4 4-4 4" />,
  reset: <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />,
};
const Ic = ({ d }) => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{I[d]}</svg>
);

export default function SymmetryEditor({ analysis, session, onChange }) {
  const { t, lang } = useLang();
  const W = analysis.width, H = analysis.height;
  const stageRef = useRef(null), hitRef = useRef(null), loupeRef = useRef(null);
  const cv = useRef({});                                   // canvases by name
  const S = useRef(null);                                  // all mutable editor state (no React re-render per pointer move)
  const onChangeRef = useRef(onChange); onChangeRef.current = onChange;

  const [tool, setTool] = useState('move');
  const [brush, setBrush] = useState(() => Math.round(clamp(W * 0.035, 8, 60)));
  const [layers, setLayers] = useState({ parts: !!analysis.parse, conf: false, mask: !analysis.parse, edits: true, mid: true, mmid: true, vec: true, pins: true });
  const [comp, setComp] = useState(session.compDefault);
  const [useOpt, setUseOpt] = useState(true);
  const [k, setK] = useState(PIN_K);
  const [hist, setHist] = useState({ u: false, r: false });
  const [active, setActive] = useState(() => session.pins.map((p) => p.enabled));
  const [zoomed, setZoomed] = useState(false);
  const [live, setLive] = useState(null);
  const parsed = !!analysis.parse;
  const [target, setTarget] = useState('face');                        // what Brush / Eraser paint: the face mask or one anatomical part
  const [parts, setParts] = useState(() => Object.fromEntries(EDITABLE.map((n) => [n, true])));
  const [rawView, setRawView] = useState(false);
  const [detail, setDetail] = useState(null);                          // { labels, features, axis, res, edited: Set }
  const num = (v, d = 1) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));
  const limit = MASK_CLAMP_FRAC * session.ipd;

  // ───────────── build the editor once per photo ─────────────
  useEffect(() => {
    const c = cv.current, stage = stageRef.current, hit = hitRef.current, loupe = loupeRef.current;
    const bitmap = ['base', 'mask', 'parts', 'conf', 'edits'], vector = ['mid', 'mmid', 'vec', 'pins'];
    bitmap.forEach((n) => { c[n].width = W; c[n].height = H; c[n].style.width = W + 'px'; c[n].style.height = H + 'px'; });
    c.base.getContext('2d').drawImage(analysis.canvas, 0, 0);
    const mctx = c.mask.getContext('2d'), ectx = c.edits.getContext('2d'), lctx = loupe.getContext('2d');
    const mimg = mctx.createImageData(W, H), eimg = ectx.createImageData(W, H);
    const md = mimg.data, ed = eimg.data;
    for (let p = 0; p < W * H; p++) { md[p * 4] = 220; md[p * 4 + 1] = 20; md[p * 4 + 2] = 60; }

    const { filtered, validity: valid0 } = session.buffers;
    const pctx = c.parts.getContext('2d'), kctx = c.conf.getContext('2d');
    const pimg = pctx.createImageData(W, H), pd = pimg.data;
    const auto = analysis.parse ? analysis.parse.labels : null;
    if (analysis.parse) {                                                         // confidence: green = sure, red = uncertain
      const kimg = kctx.createImageData(W, H), kd = kimg.data, cf = analysis.parse.conf;
      for (let p = 0; p < W * H; p++) {
        if (auto[p] === P.bg && cf[p] > 230) continue;
        const u = 1 - cf[p] / 255;
        kd[p * 4] = Math.min(255, 40 + 430 * u); kd[p * 4 + 1] = Math.max(0, 210 - 330 * u); kd[p * 4 + 2] = 90; kd[p * 4 + 3] = 90 + 150 * Math.min(1, u * 2);
      }
      kctx.putImageData(kimg, 0, 0);
    }
    const st = {
      labels: auto ? Uint8Array.from(auto) : null, target: 'face', parts: null, rawView: false, edited: new Set(), measured: null,
      mask: Uint8Array.from(filtered), valid: Uint8Array.from(valid0),           // userEditedMask (+ validity), the working copies
      pins: clonePins(session.pins), mid: { A: pt(session.mid.A), B: pt(session.mid.B) }, dx: session.maskDx,
      past: [], future: [], drag: null, ptr: null, pinch: null, ptrs: new Map(), lastTap: null,
      view: { z: 1, tx: 0, ty: 0 }, cw: 1, ch: 1, s0: 1, dpr: 1,
      raf: 0, dMask: true, dMid: true, iou: null, minfo: null, count: 0, bbox: null, snap: null, lastEmit: 0, emitT: 0,
      tool, brush, layers, comp, useOpt, k,
    };
    S.current = st;

    // ── anatomical parts bitmap ──
    const partPixel = (p) => {
      const c2 = st.labels ? (st.rawView ? analysis.parse.raw[p] : st.labels[p]) : 0;
      const on = c2 && c2 < N_PARTS && (!st.parts || st.parts[PART_NAMES[c2]]);
      if (on) { const rgb = PART_COLORS[c2]; pd[p * 4] = rgb[0]; pd[p * 4 + 1] = rgb[1]; pd[p * 4 + 2] = rgb[2]; pd[p * 4 + 3] = st.target !== 'face' && PART_NAMES[c2] === st.target ? 235 : 130; }
      else pd[p * 4 + 3] = 0;
    };
    st.paintParts = () => { if (!st.labels) return; for (let p = 0; p < W * H; p++) partPixel(p); pctx.putImageData(pimg, 0, 0); };

    // ── bitmap helpers ──
    const pixel = (p) => {                                                      // refresh one pixel of the mask + edits bitmaps
      md[p * 4 + 3] = st.mask[p] ? 255 : 0;
      const m = st.mask[p], f = filtered[p];
      if (m !== f) { ed[p * 4] = m ? 34 : 240; ed[p * 4 + 1] = m ? 211 : 185; ed[p * 4 + 2] = m ? 238 : 11; ed[p * 4 + 3] = 150; }
      else if (!st.valid[p] && m) { ed[p * 4] = 167; ed[p * 4 + 1] = 139; ed[p * 4 + 2] = 250; ed[p * 4 + 3] = 80; }
      else ed[p * 4 + 3] = 0;
    };
    const paintAll = () => {
      let n = 0;
      for (let p = 0; p < W * H; p++) { pixel(p); n += st.mask[p]; }
      mctx.putImageData(mimg, 0, 0); ectx.putImageData(eimg, 0, 0);
      st.count = n; st.bbox = maskBBox(st.mask, W, H); st.dMask = true;
      st.paintParts();
    };
    paintAll();

    // ── view (zoom / pan) ──
    const clampView = () => {
      const v = st.view, Sx = st.s0 * v.z, cw = W * Sx, ch = H * Sx;
      v.tx = cw <= st.cw ? (st.cw - cw) / 2 : clamp(v.tx, st.cw - cw, 0);
      v.ty = ch <= st.ch ? (st.ch - ch) / 2 : clamp(v.ty, st.ch - ch, 0);
    };
    const applyView = () => {
      const v = st.view, Sx = st.s0 * v.z;
      bitmap.forEach((n) => { c[n].style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${Sx})`; c[n].style.imageRendering = Sx >= 3 ? 'pixelated' : 'auto'; });
      setZoomed(v.z > 1.001);
    };
    const layout = () => {
      st.cw = stage.clientWidth || 1; st.ch = stage.clientHeight || 1; st.s0 = st.cw / W; st.dpr = Math.min(3, window.devicePixelRatio || 1);
      vector.forEach((n) => { const w = Math.round(st.cw * st.dpr), h = Math.round(st.ch * st.dpr); if (c[n].width !== w || c[n].height !== h) { c[n].width = w; c[n].height = h; } });
      clampView(); applyView();
    };
    const zoomAt = (sx, sy, z) => {
      const v = st.view, S0 = st.s0 * v.z, ix = (sx - v.tx) / S0, iy = (sy - v.ty) / S0;
      v.z = clamp(z, 1, MAX_ZOOM); const S1 = st.s0 * v.z; v.tx = sx - ix * S1; v.ty = sy - iy * S1;
      clampView(); applyView(); st.schedule();
    };
    st.zoomBy = (f) => zoomAt(st.cw / 2, st.ch / 2, st.view.z * f);
    st.zoomFit = () => { st.view = { z: 1, tx: 0, ty: 0 }; clampView(); applyView(); st.schedule(); };

    // ── history ──
    const snap = () => ({ labels: st.labels, edited: new Set(st.edited), mask: st.mask, valid: st.valid, pins: st.pins.map((p) => ({ l: pt(p.l), r: pt(p.r), enabled: p.enabled })), A: pt(st.mid.A), B: pt(st.mid.B), dx: st.dx });
    const syncUi = () => { setHist({ u: st.past.length > 0, r: st.future.length > 0 }); setActive(st.pins.map((p) => p.enabled)); };
    const record = (s) => { st.past.push(s); if (st.past.length > HISTORY_LIMIT) st.past.shift(); st.future = []; syncUi(); };
    const restore = (s) => {
      st.labels = s.labels; st.edited = new Set(s.edited); st.mask = s.mask; st.valid = s.valid; st.dx = s.dx; st.mid = { A: pt(s.A), B: pt(s.B) };
      s.pins.forEach((q, i) => { st.pins[i].l = pt(q.l); st.pins[i].r = pt(q.r); st.pins[i].enabled = q.enabled; });
      paintAll(); st.dMid = true; syncUi(); st.schedule();
    };
    st.undoFn = () => { const s = st.past.pop(); if (!s) return; st.future.push(snap()); restore(s); };
    st.redoFn = () => { const s = st.future.pop(); if (!s) return; st.past.push(snap()); restore(s); };

    // ── painting (copy-on-write) ──
    const stamp = (x, y, val) => {
      const r = st.brush / 2, r2 = r * r;
      const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(W - 1, Math.ceil(x + r)), y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(H - 1, Math.ceil(y + r));
      const cls = st.target === 'face' ? null : P[st.target];
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
        const dx = xx + 0.5 - x, dy = yy + 0.5 - y; if (dx * dx + dy * dy > r2) continue;
        const p = yy * W + xx;
        let m = val;
        if (st.labels) {
          // face target keeps the parts consistent with the mask; a part target paints that part (and the mask follows)
          const old = st.labels[p];
          let next = old;
          if (cls == null) next = val ? (IS_FACE.has(old) ? old : P.skin) : (IS_FACE.has(old) ? P.bg : old);
          else if (val) next = cls;
          else if (old === cls) next = OUTSIDE.has(cls) || cls === P.skin ? P.bg : P.skin;
          else continue;                                                             // the part eraser only removes its own part
          if (next !== old) { st.labels[p] = next; st.edited.add(old).add(next); partPixel(p); }
          m = IS_FACE.has(next) ? 1 : 0;
        }
        if (st.mask[p] !== m || !st.valid[p]) { st.count += m - st.mask[p]; st.mask[p] = m; st.valid[p] = 1; pixel(p); }   // painting decides: the pixel is now certain
      }
      if (x1 >= x0 && y1 >= y0) {
        mctx.putImageData(mimg, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1); ectx.putImageData(eimg, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        if (st.labels) pctx.putImageData(pimg, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
      }
      if (val) { if (!st.bbox) st.bbox = { x0, y0, x1, y1 }; else { st.bbox.x0 = Math.min(st.bbox.x0, x0); st.bbox.y0 = Math.min(st.bbox.y0, y0); st.bbox.x1 = Math.max(st.bbox.x1, x1); st.bbox.y1 = Math.max(st.bbox.y1, y1); } }
      st.dMask = true;
    };
    const stroke = (a, b, val) => {
      const dist = Math.hypot(b.x - a.x, b.y - a.y), step = Math.max(1, st.brush / 4), n = Math.max(1, Math.ceil(dist / step));
      for (let i = 1; i <= n; i++) stamp(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, val);
    };

    // ── maths + emit ──
    const maskLine = () => { const d = st.useOpt ? st.dx : 0; return [{ x: st.mid.A.x + d, y: st.mid.A.y }, { x: st.mid.B.x + d, y: st.mid.B.y }]; };
    const emit = (snapshot) => {
      st.snap = snapshot;
      const fire = (s) => { onChangeRef.current(s); setLive({ mask: s.maskScore, pins: s.pinsScore, dx: s.dx }); };
      const now = performance.now();
      if (now - st.lastEmit > 80) { st.lastEmit = now; fire(snapshot); }
      else if (!st.emitT) st.emitT = setTimeout(() => { st.emitT = 0; st.lastEmit = performance.now(); fire(st.snap); }, 90);
    };

    // ── vector layers (drawn in screen space through the view transform, so lines stay crisp at any zoom / DPR) ──
    const begin = (name) => {
      const ctx = c[name].getContext('2d'), v = st.view, Sx = st.s0 * v.z * st.dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c[name].width, c[name].height);
      ctx.setTransform(Sx, 0, 0, Sx, v.tx * st.dpr, v.ty * st.dpr);
      return [ctx, 1 / (st.s0 * v.z)];
    };
    const drawMid = () => {
      const [ctx, k1] = begin('mid'); const { A, B } = st.mid;
      if (st.layers.mid) {
        ctx.save(); ctx.shadowColor = 'rgba(220,20,60,.9)'; ctx.shadowBlur = 8 * k1 * st.s0 * st.view.z;
        ctx.strokeStyle = '#ff2d55'; ctx.lineWidth = 1.8 * k1; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); ctx.restore();
        ctx.fillStyle = '#dc143c'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * k1;
        for (const q of [A, B]) { ctx.beginPath(); ctx.arc(q.x, q.y, 7 * k1, 0, 6.2832); ctx.fill(); ctx.stroke(); }
        for (const a of session.anchors) { ctx.beginPath(); ctx.arc(a.x, a.y, 2.2 * k1, 0, 6.2832); ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fill(); }   // landmarks the line was fitted through
      }
      const [mA, mB] = maskLine();
      const [mctxv] = begin('mmid');
      if (st.layers.mmid && st.useOpt) {
        mctxv.strokeStyle = '#a78bfa'; mctxv.lineWidth = 1.8 * k1; mctxv.setLineDash([7 * k1, 5 * k1]);
        mctxv.beginPath(); mctxv.moveTo(mA.x, mA.y); mctxv.lineTo(mB.x, mB.y); mctxv.stroke(); mctxv.setLineDash([]);
        const m = { x: (mA.x + mB.x) / 2, y: (mA.y + mB.y) / 2 }, r = 6.5 * k1;
        mctxv.fillStyle = '#a78bfa'; mctxv.strokeStyle = '#fff'; mctxv.lineWidth = 1.3 * k1;
        mctxv.beginPath(); mctxv.moveTo(m.x, m.y - r); mctxv.lineTo(m.x + r, m.y); mctxv.lineTo(m.x, m.y + r); mctxv.lineTo(m.x - r, m.y); mctxv.closePath(); mctxv.fill(); mctxv.stroke();
      }
    };
    const drawVec = () => {
      const [ctx, k1] = begin('vec');
      if (!st.layers.vec) return;
      for (const p of st.pins) {
        if (!p.enabled) continue;
        const g = reflectPoint(p.l, st.mid.A, st.mid.B);
        ctx.strokeStyle = '#f0b90b'; ctx.lineWidth = 2 * k1; ctx.beginPath(); ctx.moveTo(g.x, g.y); ctx.lineTo(p.r.x, p.r.y); ctx.stroke();
        ctx.strokeStyle = 'rgba(237,237,240,.9)'; ctx.lineWidth = 1.4 * k1; ctx.setLineDash([3 * k1, 3 * k1]);
        ctx.beginPath(); ctx.arc(g.x, g.y, 4.5 * k1, 0, 6.2832); ctx.stroke(); ctx.setLineDash([]);
      }
    };
    const drawPins = () => {
      const [ctx, k1] = begin('pins');
      if (st.layers.pins) {
        for (const p of st.pins) for (const [q, fill] of [[p.l, '#ededf0'], [p.r, '#dc143c']]) {
          ctx.beginPath(); ctx.arc(q.x, q.y, 4.2 * k1, 0, 6.2832);
          ctx.globalAlpha = p.enabled ? 1 : 0.4; ctx.fillStyle = p.enabled ? fill : '#6b6b73'; ctx.fill();
          ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = 1.3 * k1; ctx.stroke();
          if (!p.enabled) { ctx.strokeStyle = '#ff7a8a'; ctx.beginPath(); ctx.moveTo(q.x - 4 * k1, q.y - 4 * k1); ctx.lineTo(q.x + 4 * k1, q.y + 4 * k1); ctx.stroke(); }
          ctx.globalAlpha = 1;
        }
      }
      if ((st.tool === 'brush' || st.tool === 'erase') && st.ptr) {
        ctx.beginPath(); ctx.arc(st.ptr.x, st.ptr.y, st.brush / 2, 0, 6.2832);
        ctx.strokeStyle = st.tool === 'brush' ? '#fff' : '#f0b90b'; ctx.lineWidth = 1.5 * k1; ctx.stroke();
      }
    };

    const drawLoupe = () => {
      const dr = st.drag;
      if (!dr || !dr.focus || dr.kind === 'pan') { loupe.style.display = 'none'; return; }
      loupe.style.display = 'block';
      const f = dr.focus, sx = f.x - LOUPE_SRC / 2, sy = f.y - LOUPE_SRC / 2, sc = LOUPE / LOUPE_SRC;
      lctx.imageSmoothingEnabled = false; lctx.fillStyle = '#000'; lctx.fillRect(0, 0, LOUPE, LOUPE);
      lctx.drawImage(c.base, sx, sy, LOUPE_SRC, LOUPE_SRC, 0, 0, LOUPE, LOUPE);
      if (st.layers.mask) { lctx.globalAlpha = 0.5; lctx.drawImage(c.mask, sx, sy, LOUPE_SRC, LOUPE_SRC, 0, 0, LOUPE, LOUPE); lctx.globalAlpha = 1; }
      if (st.layers.edits) lctx.drawImage(c.edits, sx, sy, LOUPE_SRC, LOUPE_SRC, 0, 0, LOUPE, LOUPE);
      const m = (q) => [(q.x - sx) * sc, (q.y - sy) * sc];
      const line = (A, B, col, dash) => { lctx.strokeStyle = col; lctx.lineWidth = 2; lctx.setLineDash(dash); lctx.beginPath(); lctx.moveTo(...m(A)); lctx.lineTo(...m(B)); lctx.stroke(); lctx.setLineDash([]); };
      if (st.layers.mid) line(st.mid.A, st.mid.B, '#ff2d55', []);
      if (st.layers.mmid && st.useOpt) { const [a, b] = maskLine(); line(a, b, '#a78bfa', [6, 4]); }
      if (st.layers.pins) for (const p of st.pins) for (const q of [p.l, p.r]) {
        if (Math.abs(q.x - f.x) > LOUPE_SRC / 2 || Math.abs(q.y - f.y) > LOUPE_SRC / 2) continue;
        lctx.beginPath(); lctx.arc(...m(q), 5, 0, 6.2832); lctx.strokeStyle = p.enabled ? '#fff' : '#888'; lctx.lineWidth = 2; lctx.stroke();
      }
      if (dr.kind === 'paint') { lctx.beginPath(); lctx.arc(LOUPE / 2, LOUPE / 2, (st.brush / 2) * sc, 0, 6.2832); lctx.strokeStyle = st.tool === 'brush' ? '#fff' : '#f0b90b'; lctx.lineWidth = 2; lctx.stroke(); }
      lctx.strokeStyle = 'rgba(255,255,255,.95)'; lctx.lineWidth = 1; lctx.beginPath();
      lctx.moveTo(LOUPE / 2, LOUPE / 2 - 16); lctx.lineTo(LOUPE / 2, LOUPE / 2 - 4); lctx.moveTo(LOUPE / 2, LOUPE / 2 + 4); lctx.lineTo(LOUPE / 2, LOUPE / 2 + 16);
      lctx.moveTo(LOUPE / 2 - 16, LOUPE / 2); lctx.lineTo(LOUPE / 2 - 4, LOUPE / 2); lctx.moveTo(LOUPE / 2 + 4, LOUPE / 2); lctx.lineTo(LOUPE / 2 + 16, LOUPE / 2); lctx.stroke();
      const side = dr.screen && dr.screen.sx < 170 && dr.screen.sy < 170 ? 'right' : 'left';
      loupe.style.left = side === 'left' ? '8px' : 'auto'; loupe.style.right = side === 'right' ? '8px' : 'auto';
    };

    const frame = () => {
      st.raf = 0;
      if (st.dMask || st.dMid) {                                  // half-resolution while a drag is in progress, full on release
        const [A, B] = maskLine();
        st.minfo = maskSymmetry(st.mask, st.valid, W, H, A, B, { bbox: st.bbox, stride: st.drag ? 2 : 1 });
        st.iou = st.minfo.iou; st.dMask = st.dMid = false;
      }
      const pinRes = scorePins(st.pins, st.mid.A, st.mid.B, st.comp, st.k);
      const usable = st.count > W * H * 0.01 && st.iou != null;
      const res = combine(pinRes, usable ? st.iou : null);
      res.vecs = st.pins.filter((p) => p.enabled).map((p) => ({ id: p.id, region: p.region, l: p.l, r: p.r, refl: reflectPoint(p.l, st.mid.A, st.mid.B) }));
      const [mA, mB] = maskLine();
      res.mid = { A: pt(st.mid.A), B: pt(st.mid.B) }; res.midMask = { A: mA, B: mB };
      res.dx = st.dx; res.useOpt = st.useOpt; res.limit = limit; res.comp = st.comp; res.maskUsable = usable;
      res.maskInfo = st.minfo; res.enabledPins = pinRes.activeCount;
      drawMid(); drawVec(); drawPins(); drawLoupe(); emit(res);
      if (st.labels && !st.drag) remeasure();
    };
    // feature measurements are recomputed only after an edit is finished, and only when the parts or the midline changed
    const remeasure = () => {
      const base = faceAxis(analysis.lm, session.mid);
      const axis = { A: { x: base.A.x + st.mid.A.x - session.mid.A.x, y: base.A.y }, B: { x: base.B.x + st.mid.B.x - session.mid.B.x, y: base.B.y } };
      const key = [axis.A.x, axis.B.x].join();
      let m = st.measured;
      if (!m || m.labels !== st.labels || m.key !== key) m = st.measured = { labels: st.labels, key, axis, features: measure(analysis, st.labels, session.lighting, axis, st.edited) };
      const res = scoreFace(analysis, { ...session, pins: st.pins, mid: st.mid, features: m.features, compDefault: st.comp });
      const edited = new Set(st.edited);
      setDetail({ labels: st.labels, features: m.features, axis: m.axis, res, edited });
    };
    st.schedule = () => { if (!st.raf) st.raf = requestAnimationFrame(frame); };

    // ── pointer ──
    const pos = (e) => {
      const r = stage.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, Sx = st.s0 * st.view.z;
      return { x: (sx - st.view.tx) / Sx, y: (sy - st.view.ty) / Sx, sx, sy };
    };
    const segDist = (p, A, B) => {
      const vx = B.x - A.x, vy = B.y - A.y, tt = clamp(((p.x - A.x) * vx + (p.y - A.y) * vy) / (vx * vx + vy * vy || 1), 0, 1);
      return Math.hypot(A.x + tt * vx - p.x, A.y + tt * vy - p.y);
    };
    const hitTest = (p) => {
      const k1 = 1 / (st.s0 * st.view.z), R = 16 * k1, { A, B } = st.mid;
      let best = null, bd = R;
      if (st.layers.pins) st.pins.forEach((pin, i) => ['r', 'l'].forEach((side) => {
        const q = pin[side], dd = Math.hypot(q.x - p.x, q.y - p.y);
        if (dd < bd) { bd = dd; best = { kind: 'pin', i, side, off: { x: q.x - p.x, y: q.y - p.y } }; }
      }));
      if (best) return best;
      if (st.layers.mid) {
        const c0 = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
        if (Math.hypot(A.x - p.x, A.y - p.y) < R) return { kind: 'midA', off: { x: A.x - p.x } };
        if (Math.hypot(B.x - p.x, B.y - p.y) < R) return { kind: 'midB', off: { x: B.x - p.x } };
        if (Math.hypot(c0.x - p.x, c0.y - p.y) < R) return { kind: 'midC', start: p.x, A0: A.x, B0: B.x };
      }
      const dA = st.layers.mid ? segDist(p, A, B) : Infinity;
      let dM = Infinity;
      if (st.layers.mmid && st.useOpt) { const [mA, mB] = maskLine(); dM = segDist(p, mA, mB); }
      if (Math.min(dA, dM) < 9 * k1) return dM + 0.5 * k1 < dA ? { kind: 'mm', start: p.x, dx0: st.dx } : { kind: 'midC', start: p.x, A0: A.x, B0: B.x };
      return null;
    };
    const limitTilt = (moved) => {
      const lim = Math.tan((MAX_TILT_DEG * Math.PI) / 180) * (st.mid.B.y - st.mid.A.y);
      const other = moved === 'A' ? st.mid.B : st.mid.A, me = moved === 'A' ? st.mid.A : st.mid.B;
      me.x = clamp(me.x, other.x - lim, other.x + lim);
    };
    const startPinch = () => {
      const [a, b] = [...st.ptrs.values()];
      st.drag = null; st.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: st.view.z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, tx: st.view.tx, ty: st.view.ty };
    };

    st.onDown = (e) => {
      const r = stage.getBoundingClientRect(); st.ptrs.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
      try { hit.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (st.ptrs.size === 2) { startPinch(); st.schedule(); return; }
      if (st.ptrs.size > 2) return;
      const p = pos(e);
      if (e.pointerType === 'mouse' && e.button === 1 || e.button === 2 || st.tool === 'pan') {
        st.drag = { kind: 'pan', sx0: p.sx, sy0: p.sy, tx0: st.view.tx, ty0: st.view.ty }; hit.style.cursor = 'grabbing'; e.preventDefault(); return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (st.tool === 'brush' || st.tool === 'erase') {
        if (st.rawView) return;
        record(snap()); st.mask = st.mask.slice(); st.valid = st.valid.slice(); if (st.labels) st.labels = st.labels.slice();                    // history keeps the old buffers; strokes edit fresh copies
        const val = st.tool === 'brush' ? 1 : 0;
        st.drag = { kind: 'paint', val, last: p, focus: p, screen: p }; stamp(p.x, p.y, val);
      } else {
        const h = hitTest(p); if (!h) return;
        if (h.kind === 'pin') {                                                                      // double-click / double-tap = include / exclude this pin
          const now = performance.now();
          if (st.lastTap && st.lastTap.i === h.i && now - st.lastTap.t < 350) { record(snap()); st.pins[h.i].enabled = !st.pins[h.i].enabled; syncUi(); st.lastTap = null; st.schedule(); return; }
          st.lastTap = { i: h.i, t: now };
        }
        st.drag = { ...h, focus: p, screen: p, pre: snap(), moved: false };
      }
      st.ptr = p; e.preventDefault(); st.schedule();
    };
    st.onMove = (e) => {
      const r = stage.getBoundingClientRect(), cur = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (st.ptrs.has(e.pointerId)) st.ptrs.set(e.pointerId, cur);
      if (st.pinch && st.ptrs.size >= 2) {
        const [a, b] = [...st.ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1, cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, pc = st.pinch;
        const S0 = st.s0 * pc.z, ix = (pc.cx - pc.tx) / S0, iy = (pc.cy - pc.ty) / S0;
        st.view.z = clamp(pc.z * (d / pc.d), 1, MAX_ZOOM); const S1 = st.s0 * st.view.z;
        st.view.tx = cx - ix * S1; st.view.ty = cy - iy * S1; clampView(); applyView(); st.schedule(); e.preventDefault(); return;
      }
      const p = pos(e); st.ptr = p;
      const dr = st.drag;
      if (!dr) {
        hit.style.cursor = st.tool === 'pan' ? 'grab' : st.tool !== 'move' ? 'none' : hitTest(p) ? 'grab' : 'default';
        if (st.tool === 'brush' || st.tool === 'erase') st.schedule();
        return;
      }
      dr.screen = p;
      if (dr.kind === 'pan') { st.view.tx = dr.tx0 + (p.sx - dr.sx0); st.view.ty = dr.ty0 + (p.sy - dr.sy0); clampView(); applyView(); st.schedule(); return; }
      if (dr.pre && !dr.moved) { dr.moved = true; record(dr.pre); }                                  // history entry only once something really moves
      const px = clamp(p.x, 0, W), py = clamp(p.y, 0, H);
      if (dr.kind === 'paint') { stroke(dr.last, p, dr.val); dr.last = p; dr.focus = p; }
      else if (dr.kind === 'pin') { const q = st.pins[dr.i][dr.side]; q.x = clamp(px + dr.off.x, 0, W); q.y = clamp(py + dr.off.y, 0, H); dr.focus = pt(q); }
      else if (dr.kind === 'midA') { st.mid.A.x = clamp(px + dr.off.x, 0, W); limitTilt('A'); st.dMid = true; dr.focus = pt(st.mid.A); }
      else if (dr.kind === 'midB') { st.mid.B.x = clamp(px + dr.off.x, 0, W); limitTilt('B'); st.dMid = true; dr.focus = pt(st.mid.B); }
      else if (dr.kind === 'midC') { const d = px - dr.start; st.mid.A.x = dr.A0 + d; st.mid.B.x = dr.B0 + d; st.dMid = true; dr.focus = { x: (st.mid.A.x + st.mid.B.x) / 2, y: clamp(py, st.mid.A.y, st.mid.B.y) }; }
      else if (dr.kind === 'mm') { st.dx = clamp(dr.dx0 + (px - dr.start), -limit, limit); st.dMid = true; const [a, b] = maskLine(); dr.focus = { x: (a.x + b.x) / 2, y: clamp(py, a.y, b.y) }; }
      e.preventDefault(); st.schedule();
    };
    st.onUp = (e) => {
      st.ptrs.delete(e.pointerId);
      try { hit.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (st.ptrs.size < 2) st.pinch = null;
      if (!st.drag) return;
      st.drag = null; st.dMask = true; hit.style.cursor = st.tool === 'pan' ? 'grab' : st.tool === 'move' ? 'default' : 'none';
      st.schedule();
      setTimeout(() => { if (st.snap) { onChangeRef.current(st.snap); setLive({ mask: st.snap.maskScore, pins: st.snap.pinsScore, dx: st.snap.dx }); } }, 120);   // exact full-resolution numbers
    };
    st.onLeave = () => { if (!st.drag) { st.ptr = null; st.schedule(); } };
    st.onWheel = (e) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const p = pos(e); zoomAt(p.sx, p.sy, st.view.z * Math.exp(-e.deltaY * 0.0025)); };
    st.onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? st.redoFn() : st.undoFn(); }
      else if (mod && key === 'y') { e.preventDefault(); st.redoFn(); }
    };
    hit.addEventListener('wheel', st.onWheel, { passive: false });

    // ── buttons ──
    st.refit = () => {                                      // anatomical line back to the landmark fit, mask midline re-searched inside ±0.10 IPD
      record(snap());
      st.mid = { A: pt(session.mid.A), B: pt(session.mid.B) };
      const r = searchMaskMidline(st.mask, st.valid, W, H, st.mid, session.ipd, { clampFrac: MASK_CLAMP_FRAC, lambda: 0.03 });
      st.dx = r.found ? r.dx : 0; st.dMid = true; st.schedule();
    };
    st.resetFn = () => {
      st.labels = auto ? Uint8Array.from(auto) : null; st.edited = new Set(); st.measured = null; st.mask = Uint8Array.from(filtered); st.valid = Uint8Array.from(valid0); st.pins = clonePins(session.pins);
      st.mid = { A: pt(session.mid.A), B: pt(session.mid.B) }; st.dx = session.maskDx; st.past = []; st.future = [];
      setComp(session.compDefault); setUseOpt(true); setK(PIN_K); syncUi(); paintAll(); st.dMid = true; st.zoomFit();
    };
    st.togglePin = (i) => { record(snap()); st.pins[i].enabled = !st.pins[i].enabled; syncUi(); st.schedule(); };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { layout(); st.schedule(); }) : null;
    if (ro) ro.observe(stage);
    layout(); st.schedule();
    return () => {
      cancelAnimationFrame(st.raf); clearTimeout(st.emitT); if (ro) ro.disconnect(); hit.removeEventListener('wheel', st.onWheel);
      if (S.current === st) S.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, session]);

  // mirror the toolbar state into the editor and recompute
  useEffect(() => {
    const st = S.current; if (!st) return;
    st.tool = tool; st.brush = brush; st.layers = layers; st.comp = comp; st.useOpt = useOpt; st.k = k; st.dMid = true;
    if (hitRef.current) hitRef.current.style.cursor = tool === 'pan' ? 'grab' : tool === 'move' ? 'default' : 'none';
    st.schedule();
  }, [tool, brush, layers, comp, useOpt, k]);

  useEffect(() => {
    const st = S.current; if (!st) return;
    st.target = target; st.parts = parts; st.rawView = rawView; st.paintParts();
  }, [target, parts, rawView, analysis, session]);

  const ev = (name) => (e) => S.current && S.current[name](e);
  const toggle = (key) => setLayers((l) => ({ ...l, [key]: !l[key] }));
  const act = (name) => () => S.current && S.current[name]();
  const layerList = [...(parsed ? [['parts', 'sym.layer.parts'], ['conf', 'sym.layer.conf']] : []), ['mask', 'sym.layer.mask'], ['edits', 'sym.layer.edits'], ['mid', 'sym.layer.mid'], ['mmid', 'sym.layer.midmask'], ['pins', 'sym.layer.pins'], ['vec', 'sym.layer.vec']];
  const bitmapStyle = { position: 'absolute', left: 0, top: 0, transformOrigin: '0 0', pointerEvents: 'none' };
  const setRef = (n) => (el) => { if (el) cv.current[n] = el; };
  const issueIds = new Set(session.issues.map((x) => x.id));

  return (
    <div className="sym-editor">
      <div className="sym-stage-col">
        <div className="sym-stage" ref={stageRef} tabIndex={0} onKeyDown={ev('onKey')} style={{ aspectRatio: `${W} / ${H}`, maxWidth: `min(100%, calc(72vh * ${W / H}))` }}>
          <canvas ref={setRef('base')} style={bitmapStyle} />
          <canvas ref={setRef('mask')} className="sym-mask" style={{ ...bitmapStyle, display: layers.mask ? 'block' : 'none' }} />
          <canvas ref={setRef('parts')} className="sym-parts-cv" style={{ ...bitmapStyle, display: layers.parts ? 'block' : 'none' }} />
          <canvas ref={setRef('conf')} className="sym-conf-cv" style={{ ...bitmapStyle, display: layers.conf ? 'block' : 'none' }} />
          <canvas ref={setRef('edits')} className="sym-edits" style={{ ...bitmapStyle, display: layers.edits ? 'block' : 'none' }} />
          <canvas ref={setRef('mid')} className="sym-cv" style={{ display: layers.mid ? 'block' : 'none' }} />
          <canvas ref={setRef('mmid')} className="sym-cv" style={{ display: layers.mmid && useOpt ? 'block' : 'none' }} />
          <canvas ref={setRef('vec')} className="sym-cv" style={{ display: layers.vec ? 'block' : 'none' }} />
          <canvas ref={setRef('pins')} className="sym-cv" style={{ display: layers.pins || tool === 'brush' || tool === 'erase' ? 'block' : 'none' }} />
          <div ref={hitRef} className="sym-hit" onPointerDown={ev('onDown')} onPointerMove={ev('onMove')} onPointerUp={ev('onUp')} onPointerCancel={ev('onUp')} onPointerLeave={ev('onLeave')} onContextMenu={(e) => e.preventDefault()} />
          <div className="sym-zoom" role="group" aria-label={t('sym.zoom')}>
            <button type="button" aria-label={t('sym.zoom.in')} onClick={() => S.current && S.current.zoomBy(1.5)}>+</button>
            <button type="button" aria-label={t('sym.zoom.out')} onClick={() => S.current && S.current.zoomBy(1 / 1.5)}>−</button>
            <button type="button" aria-label={t('sym.zoom.fit')} className={zoomed ? '' : 'dim'} onClick={act('zoomFit')}>⤢</button>
          </div>
          <canvas ref={loupeRef} className="sym-loupe" width={LOUPE} height={LOUPE} aria-hidden="true" />
        </div>
        <p className="muted small sym-tip">{t('sym.editor.tip')}</p>
        {detail && detail.features.nose && <NoseView analysis={analysis} labels={detail.labels} nose={detail.features.nose} axis={detail.axis} />}
      </div>

      <aside className="sym-tools">
        <div className="sym-tool-group four" role="group" aria-label={t('sym.tools')}>
          {[['move', t('sym.tool.move')], ['brush', t('sym.tool.brush')], ['erase', t('sym.tool.erase')], ['pan', t('sym.tool.pan')]].map(([id, label]) => (
            <button key={id} type="button" className={'sym-tool' + (tool === id ? ' on' : '')} aria-pressed={tool === id} onClick={() => setTool(id)}>
              <Ic d={id} /><span>{label}</span>
            </button>
          ))}
        </div>

        <label className={'sym-range' + (tool === 'brush' || tool === 'erase' ? '' : ' dim')}>
          <span>{t('sym.brush.size')} <b>{brush}</b></span>
          <input type="range" min="4" max="120" value={brush} onChange={(e) => setBrush(+e.target.value)} />
        </label>

        {parsed && (
          <div className="sym-partsel">
            <label className="sym-range">
              <span>{t('sym.target')}</span>
              <select value={target} onChange={(e) => { setTarget(e.target.value); if (e.target.value !== 'face') { setParts((v) => ({ ...v, [e.target.value]: true })); setLayers((l) => ({ ...l, parts: true })); } }}>
                <option value="face">{t('sym.layer.mask')}</option>
                {EDITABLE.map((n) => <option key={n} value={n}>{t('sym.part.' + n)}</option>)}
              </select>
            </label>
            <div className="sym-part-list">
              {EDITABLE.map((n) => (
                <label key={n} className="sym-check sm">
                  <input type="checkbox" checked={parts[n]} onChange={() => setParts((v) => ({ ...v, [n]: !v[n] }))} />
                  <span><i className="sw" style={{ background: `rgb(${PART_COLORS[P[n]].join()})` }} aria-hidden="true" />{t('sym.part.' + n)}
                    {detail && <em className="tag">{t(detail.edited.has(P[n]) ? 'sym.state.edited' : 'sym.state.auto')}</em>}</span>
                </label>
              ))}
            </div>
            <label className="sym-check"><input type="checkbox" checked={rawView} onChange={(e) => { setRawView(e.target.checked); if (e.target.checked) setLayers((l) => ({ ...l, parts: true })); }} /><span>{t('sym.raw')}<small className="muted">{t('sym.raw.hint')}</small></span></label>
          </div>
        )}

        <div className="sym-actions two">
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('undoFn')} disabled={!hist.u}><Ic d="undo" />{t('sym.undo')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('redoFn')} disabled={!hist.r}><Ic d="redo" />{t('sym.redo')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('refit')}><Ic d="fit" />{t('sym.refit')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={act('resetFn')}><Ic d="reset" />{t('sym.reset')}</button>
        </div>

        <div className="sym-layers">
          <span className="sym-label">{t('sym.layers')}</span>
          {layerList.map(([key, label]) => (
            <label key={key} className="sym-check"><input type="checkbox" checked={layers[key]} onChange={() => toggle(key)} /><span><i className={'sw sw-' + key} aria-hidden="true" />{t(label)}</span></label>
          ))}
        </div>

        <label className="sym-check">
          <input type="checkbox" checked={useOpt} onChange={(e) => setUseOpt(e.target.checked)} />
          <span>{t('sym.maskmid.use')}<small className="muted">{t('sym.maskmid.hint', { l: num(limit, 1) })}</small></span>
        </label>

        {session.compAvailable && (
          <label className="sym-check sym-comp">
            <input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} />
            <span>{t('sym.comp')}<small className="muted">{t('sym.comp.hint')}</small></span>
          </label>
        )}

        <details className="sym-pins" open>
          <summary>{t('sym.pins.title')} <b>{t('sym.pins.count', { n: active.filter(Boolean).length, m: active.length })}</b></summary>
          {REGIONS.map((reg) => (
            <div key={reg} className="sym-pin-group">
              <span className="sym-label">{t('sym.region.' + reg)}</span>
              {session.pins.map((p, i) => p.region === reg && (
                <label key={p.id} className="sym-check sm">
                  <input type="checkbox" checked={!!active[i]} onChange={() => S.current && S.current.togglePin(i)} />
                  <span>{t('sym.pin.' + p.id)}{p.optional && <em className="tag">{t('sym.pin.optional')}</em>}{issueIds.has(p.id) && <em className="tag warn" title={t('sym.pin.issue')}>!</em>}</span>
                </label>
              ))}
            </div>
          ))}
        </details>

        <details className="sym-adv">
          <summary>{t('sym.adv')}</summary>
          <label className="sym-range"><span>{t('sym.k')} <b>{k.toFixed(1)}</b></span><input type="range" min="1.5" max="6" step="0.1" value={k} onChange={(e) => setK(+e.target.value)} /></label>
          <small className="muted">{t('sym.k.hint')}</small>
        </details>

        {detail && (
          <ul className="sym-meas" aria-label={t('sym.res.features')}>
            <li className="head"><span>{t('sym.total')}</span><b dir="ltr">{num(detail.res.total)}%</b></li>
            {Object.entries(detail.res.detail || {}).map(([id, d]) => (
              <li key={id}>
                <span>{t('sym.region.' + id)}<small className="muted">{d.basis === 'both' || d.basis === 'segmentation' ? t('sym.conf', { p: num(100 * d.confidence, 0) }) : t('sym.basis.' + d.basis)}</small></span>
                <b dir="ltr">{num(d.score)}%</b>
              </li>
            ))}
          </ul>
        )}

        <div className="sym-live" aria-live="off">
          <div><span>{t('sym.live.mask')}</span><b>{num(live && live.mask)}%</b></div>
          <div><span>{t('sym.live.pins')}</span><b>{num(live && live.pins)}%</b></div>
          <div className="wide"><span>{t('sym.live.shift')}</span><b dir="ltr">{num(useOpt && live ? live.dx : 0, 1)} px <small className="muted">±{num(limit, 1)}</small></b></div>
        </div>
      </aside>
    </div>
  );
}
