import { useEffect, useRef } from 'react';

/*
  Ring of flames around the skull. Only burns while he speaks; louder voice = bigger flames.
  Plain canvas, half-res, ~30 fps, stops drawing when silent. The canvas is 170% of the skull and sits behind it.
*/
const S = 340, C = S / 2, R = 100;                       // internal size, centre, skull radius (frame = 200 of 340)
const rnd = (a, b) => a + Math.random() * (b - a);

function sprite(stops) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  stops.forEach(([o, col]) => g.addColorStop(o, col));
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return c;
}

export default function FireRing({ active, stageRef }) {
  const ref = useRef(null);
  const on = useRef(false);
  const wake = useRef(null);
  on.current = active;
  useEffect(() => { if (active && wake.current) wake.current(); }, [active]);

  useEffect(() => {
    const canvas = ref.current, ctx = canvas && canvas.getContext('2d');
    if (!ctx) return undefined;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const core = sprite([[0, 'rgba(255,230,140,.8)'], [0.3, 'rgba(255,140,30,.55)'], [1, 'rgba(160,20,0,0)']]);
    const mid = sprite([[0, 'rgba(255,120,20,.6)'], [0.5, 'rgba(220,50,0,.3)'], [1, 'rgba(120,0,0,0)']]);
    const smoke = sprite([[0, 'rgba(120,20,0,.35)'], [1, 'rgba(40,0,0,0)']]);
    const parts = [];
    let raf = 0, last = 0, onScreen = true, spin = 0, level = 0, intensity = 0;

    const spawn = () => {
      const a = Math.random() * Math.PI * 2, out = rnd(35, 90) * (0.6 + level * 0.9);
      parts.push({
        x: C + Math.cos(a) * (R - 4), y: C + Math.sin(a) * (R - 4),
        vx: Math.cos(a) * out, vy: Math.sin(a) * out - rnd(30, 70),   // outward, with flames always licking upward
        r: rnd(14, 30) * (1 + level * 0.6), age: 0, life: rnd(0.55, 1.1),
        img: Math.random() < 0.4 ? core : Math.random() < 0.8 ? mid : smoke,
      });
    };

    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (!onScreen || now - last < 32) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      level = parseFloat(stageRef.current?.style.getPropertyValue('--lvl')) || 0;
      intensity += ((on.current ? 1 : 0) - intensity) * 0.12;
      canvas.style.opacity = intensity.toFixed(2);
      spin += dt;
      if (on.current) { const n = Math.round(5 + level * 9); for (let i = 0; i < n && parts.length < 260; i++) spawn(); }
      ctx.clearRect(0, 0, S, S);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.age += dt;
        if (p.age >= p.life) { parts.splice(i, 1); continue; }
        p.x += (p.vx + Math.sin(spin * 7 + i) * 14) * dt; p.y += p.vy * dt; p.vy -= 60 * dt;   // heat rises
        const t = p.age / p.life, r = p.r * (1 - t * 0.65);
        ctx.globalAlpha = Math.min(1, t * 6) * (1 - t);
        ctx.drawImage(p.img, p.x - r, p.y - r * 1.3, r * 2, r * 2.6);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      if (!on.current && intensity < 0.02 && !parts.length) { cancelAnimationFrame(raf); raf = 0; }   // asleep until he speaks again
    };
    wake.current = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
    const io = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; }) : null;
    io?.observe(canvas);
    if (on.current) wake.current();
    return () => { cancelAnimationFrame(raf); raf = 0; wake.current = null; io?.disconnect(); };
  }, [stageRef]);

  return <canvas ref={ref} width={S} height={S} className="fire-ring" aria-hidden="true" />;
}
