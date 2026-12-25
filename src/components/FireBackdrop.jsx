import { useEffect, useRef } from 'react';

/*
  Fire and embers behind the skull. Plain canvas, no library.
  Light on phones: drawn at half resolution, ~30 fps, paused when off screen or in a background tab.
  levelFrom = element whose --lvl (voice volume 0..1) makes the fire flare while he speaks.
*/
const W = 360, H = 270;                                  // internal size (CSS stretches it)
const rnd = (a, b) => a + Math.random() * (b - a);

function sprite(stops) {                                 // pre-drawn soft dot: far cheaper than a gradient per particle
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  stops.forEach(([o, col]) => g.addColorStop(o, col));
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return c;
}

export default function FireBackdrop({ levelFrom }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas && canvas.getContext('2d');
    if (!ctx) return undefined;
    const hot = sprite([[0, 'rgba(255,190,90,.55)'], [0.35, 'rgba(235,70,20,.32)'], [1, 'rgba(120,0,0,0)']]);
    const red = sprite([[0, 'rgba(220,30,20,.42)'], [0.5, 'rgba(140,0,0,.2)'], [1, 'rgba(60,0,0,0)']]);

    const flame = (p = {}) => {
      const off = rnd(-1, 1) * rnd(0.2, 1);              // denser in the middle
      p.x = W / 2 + off * W * 0.46; p.ph = rnd(0, 7); p.y = H + rnd(-6, 22);
      p.vx = -off * rnd(4, 20); p.vy = -rnd(110, 250) * (1 - Math.abs(off) * 0.35);
      p.r = rnd(20, 48); p.age = 0; p.life = rnd(1.0, 2.0); p.img = Math.random() < 0.55 ? hot : red;
      return p;
    };
    const ember = (p = {}) => {
      p.x = W / 2 + rnd(-0.42, 0.42) * W; p.y = H - rnd(0, 40);
      p.vy = -rnd(35, 100); p.r = rnd(0.7, 2); p.age = 0; p.life = rnd(1.4, 3.2); p.ph = rnd(0, 7);
      return p;
    };
    const flames = Array.from({ length: 170 }, () => flame());
    const embers = Array.from({ length: 70 }, () => ember());
    let boost = 0, clock = 0;

    const step = (dt) => {
      const lvl = parseFloat(levelFrom?.current?.querySelector('.skull-stage')?.style.getPropertyValue('--lvl')) || 0;
      boost += (lvl - boost) * (lvl > boost ? 0.5 : 0.12);
      clock += dt;
      const k = 1 + boost * 0.9;
      const wind = Math.sin(clock * 0.9) * 26 + Math.sin(clock * 2.3) * 12;   // the whole fire sways left and right
      const flick = 0.82 + Math.sin(clock * 11) * 0.06 + Math.sin(clock * 17.3) * 0.05 + boost * 0.25;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      for (const p of flames) {
        p.age += dt; if (p.age >= p.life) flame(p);
        p.x += (p.vx + wind * (1 - p.y / H) * 1.4 + Math.sin(p.age * 5 + p.ph) * 22) * dt; p.y += p.vy * dt * k;   // curling tongues
        const t = p.age / p.life, r = p.r * (1 - t * 0.7) * (1 + boost * 0.4);
        ctx.globalAlpha = Math.max(0, Math.min(1, t * 5) * (1 - t) * flick);
        ctx.drawImage(p.img, p.x - r, p.y - r * 1.4, r * 2, r * 2.8);
      }
      ctx.fillStyle = '#ffb060';
      for (const p of embers) {
        p.age += dt; if (p.age >= p.life) ember(p);
        p.y += p.vy * dt * k; p.x += (Math.sin(p.age * 3 + p.ph) * 18 + wind * 0.5) * dt;
        ctx.globalAlpha = Math.max(0, 1 - p.age / p.life);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.3); ctx.fill();
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    };

    for (let i = 0; i < 60; i++) step(0.033);            // start with the fire already burning
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;   // still picture

    let raf = 0, last = 0, onScreen = true;
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (!onScreen || now - last < 32) return;
      step(Math.min(0.05, (now - last) / 1000)); last = now;
    };
    raf = requestAnimationFrame(loop);                   // the browser pauses this by itself in background tabs
    const io = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; }) : null;
    io?.observe(canvas);
    return () => { cancelAnimationFrame(raf); io?.disconnect(); };
  }, [levelFrom]);

  return <canvas ref={ref} width={W} height={H} className="fire-canvas" aria-hidden="true" />;
}
