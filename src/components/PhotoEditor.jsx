import { useEffect, useRef, useState } from 'react';

const SIZE = 256; // saved picture, in pixels

// Drag to move, slider or mouse wheel to zoom. The circle shows what will be visible.
export default function PhotoEditor({ image, onDone, onCancel }) {
  const canvasRef = useRef(null);
  const last = useRef(null);
  const [view, setView] = useState({ zoom: 1, turn: 0, x: 0, y: 0 });

  // keep the zoom in range and never leave an empty edge
  function fit({ zoom, turn, x, y }) {
    zoom = Math.min(4, Math.max(1, zoom));
    const scale = (SIZE / Math.min(image.width, image.height)) * zoom;
    const sideways = turn % 2 === 1;
    const maxX = ((sideways ? image.height : image.width) * scale - SIZE) / 2;
    const maxY = ((sideways ? image.width : image.height) * scale - SIZE) / 2;
    const clamp = (v, max) => Math.min(max, Math.max(-max, v));
    return { zoom, turn, x: clamp(x, maxX), y: clamp(y, maxY) };
  }

  useEffect(() => {
    const ctx = canvasRef.current.getContext('2d');
    const scale = (SIZE / Math.min(image.width, image.height)) * view.zoom;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; // behind transparent pictures
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.translate(SIZE / 2 + view.x, SIZE / 2 + view.y);
    ctx.rotate((view.turn * Math.PI) / 2);
    ctx.scale(scale, scale);
    ctx.drawImage(image, -image.width / 2, -image.height / 2);
  }, [image, view]);

  function move(e) {
    if (!last.current) return;
    const ratio = SIZE / e.currentTarget.clientWidth;
    const dx = (e.clientX - last.current.x) * ratio;
    const dy = (e.clientY - last.current.y) * ratio;
    last.current = { x: e.clientX, y: e.clientY };
    setView((v) => fit({ ...v, x: v.x + dx, y: v.y + dy }));
  }

  const zoomTo = (zoom) => setView((v) => fit({ ...v, zoom, x: (v.x * zoom) / v.zoom, y: (v.y * zoom) / v.zoom }));

  return (
    <div className="editor">
      <div className="crop">
        <canvas
          ref={canvasRef}
          width={SIZE}
          height={SIZE}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            last.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerMove={move}
          onPointerUp={() => (last.current = null)}
          onPointerCancel={() => (last.current = null)}
          onWheel={(e) => zoomTo(view.zoom - e.deltaY * 0.002)}
        />
      </div>
      <label className="field">
        تكبير
        <input type="range" min="1" max="4" step="0.01" value={view.zoom} onChange={(e) => zoomTo(Number(e.target.value))} />
      </label>
      <div className="editor-actions">
        <button type="button" className="login-btn" onClick={() => onDone(canvasRef.current.toDataURL('image/jpeg', 0.85))}>استخدام الصورة</button>
        <button type="button" className="login-btn is-quiet" onClick={() => setView((v) => fit({ ...v, turn: (v.turn + 1) % 4, x: -v.y, y: v.x }))}>تدوير</button>
        <button type="button" className="login-btn is-quiet" onClick={onCancel}>إلغاء</button>
      </div>
    </div>
  );
}
