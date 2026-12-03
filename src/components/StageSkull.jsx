import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

/*
  Skull for the recording stage (/skull-stage).
  Same face as the homepage hero: base image + 6 mouth frames driven by the real voice volume + slow eye-socket expressions.
  Extra for video: red eye glow, shock-wave rings on loud hits, tiny shake, and `--lvl` (0..1 voice volume) on the root so
  the page can react (glow, background). It owns the <audio> element; the page drives it through the ref:
    load(url) -> Promise<duration>   unlock()   start()   stop()   getLevel()   getTime()   isPlaying()
  Props: onFrame(time, duration) every animation frame while playing, onEnded(), onTap().
*/
const FRAMES = 6, FX = 170, FY = 376, FW = 200, FH = 136;
const EYES = [{ cx: 207, cy: 265, sgn: 1 }, { cx: 322, cy: 263, sgn: -1 }];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const StageSkull = forwardRef(function StageSkull({ onFrame, onEnded, onTap, shake = true }, ref) {
  const rootRef = useRef(null);
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);   // mouth
  const eyesRef = useRef(null);     // eye-socket expressions
  const sheetRef = useRef(null);
  const pulseRefs = useRef([]);
  const pulseN = useRef(0);

  const audioRef = useRef(null);
  const ctxRef = useRef(null);
  const analyserRef = useRef(null);
  const rafRef = useRef(0);
  const speakingRef = useRef(false);
  const levelRef = useRef(0);
  const rawRef = useRef(0);
  const frameRef = useRef({ k: 0, t: 0 });
  const wakeRef = useRef(null);
  const cb = useRef({});
  cb.current = { onFrame, onEnded, shake };

  const drawFrame = (k) => {
    const c = canvasRef.current, img = sheetRef.current;
    if (!c || !img || !img.complete) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    ctx.drawImage(img, k * FW, 0, FW, FH, FX, FY, FW, FH);
  };
  const setJaw = (v, force) => {
    levelRef.current = v;
    const now = performance.now();
    const k = clamp(Math.round(v * (FRAMES - 1)), 0, FRAMES - 1);
    const f = frameRef.current;
    if (k === f.k) return;
    if (!force && now - f.t < 55) return;
    f.k = k; f.t = now;
    drawFrame(k);
  };

  useEffect(() => {
    const img = new Image();
    img.onload = () => drawFrame(0);
    img.src = '/skull-mouth.png';
    sheetRef.current = img;
  }, []);

  // ---- eye expressions (same behaviour as the homepage skull) ----
  useEffect(() => {
    const canvas = eyesRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = 160; tmp.height = 100;
    const tctx = tmp.getContext('2d');
    const img = new Image();
    let ready = false;
    img.onload = () => { ready = true; };
    img.src = '/skull-base.png';

    const cur = { drop: 0, tilt: 0, squint: 0, wide: 0 };
    const shown = { drop: -1, tilt: -1, squint: -1, wide: -1 };
    let raf = 0, last = 0, lastDraw = 0, running = false, drawn = false;
    let med = 0, long = 0, active = 0;

    const drawEye = (cx, cy, sgn, e) => {
      const sy = 1 - e.squint * 0.3 + e.wide * 0.22, sx = 1 + e.wide * 0.1;
      tctx.globalCompositeOperation = 'source-over';
      tctx.clearRect(0, 0, 160, 100);
      tctx.save();
      tctx.translate(80, 50 + e.drop * 5 - e.wide * 3);
      tctx.rotate(sgn * e.tilt);
      tctx.scale(sx, sy);
      tctx.translate(-cx, -cy);
      tctx.drawImage(img, cx - 90, cy - 60, 180, 120, cx - 90, cy - 60, 180, 120);
      tctx.restore();
      tctx.globalCompositeOperation = 'destination-in';
      tctx.save();
      tctx.translate(80, 47);
      tctx.scale(66, 40);
      const g = tctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.55, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      tctx.fillStyle = g;
      tctx.beginPath(); tctx.arc(0, 0, 1, 0, Math.PI * 2); tctx.fill();
      tctx.restore();
      ctx.drawImage(tmp, cx - 80, cy - 50);
    };

    const loop = (now) => {
      if (document.hidden) { running = false; return; }
      raf = requestAnimationFrame(loop);
      if (now - lastDraw < 33) return;
      const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now; lastDraw = now;
      const talking = speakingRef.current;
      const e = talking ? rawRef.current / 0.2 : 0;
      med  += (e - med)  * (1 - Math.exp(-dt / 0.45));
      long += (e - long) * (1 - Math.exp(-dt / 2.5));
      active += ((talking ? 1 : 0) - active) * (1 - Math.exp(-dt / 0.7));
      const push  = clamp((med - long) / 0.2, 0, 1);
      const quiet = clamp(1 - med / 0.7, 0, 1);
      const peak  = clamp((med - 0.95) / 0.25, 0, 1);
      const calm = 1 - 0.95 * quiet;
      const target = {
        drop:   active * calm * (0.18 + 0.38 * push),
        tilt:   active * calm * (0.05 + 0.09 * push),
        squint: active * calm * (0.15 + 0.28 * push),
        wide:   active * 0.28 * peak,
      };
      const k = 1 - Math.exp(-dt * 3.5);
      let delta = 0, moving = false;
      for (const key in cur) {
        cur[key] += (target[key] - cur[key]) * k;
        delta = Math.max(delta, Math.abs(cur[key] - shown[key]));
        if (Math.abs(cur[key]) > 0.004 || Math.abs(target[key] - cur[key]) > 0.004) moving = true;
      }
      if (ready && moving && delta > 0.012) {
        ctx.clearRect(0, 0, 512, 512);
        for (const eye of EYES) drawEye(eye.cx, eye.cy, eye.sgn, cur);
        for (const key in cur) shown[key] = cur[key];
        drawn = true;
      } else if (!moving && drawn) {
        ctx.clearRect(0, 0, 512, 512);
        drawn = false;
        for (const key in shown) shown[key] = -1;
      }
      if (!talking && !moving) { running = false; cancelAnimationFrame(raf); }
    };
    const wake = () => {
      if (running) return;
      running = true; last = 0;
      raf = requestAnimationFrame(loop);
    };
    wakeRef.current = wake;
    const onVis = () => { if (!document.hidden && speakingRef.current) wake(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelAnimationFrame(raf); running = false; wakeRef.current = null; document.removeEventListener('visibilitychange', onVis); };
  }, []);

  const pulse = () => {
    const el = pulseRefs.current[pulseN.current++ % 3];
    if (!el || !el.animate) return;
    el.animate(
      [{ opacity: 0.6, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.42)' }],
      { duration: 1000, easing: 'cubic-bezier(.15,.65,.25,1)' }
    );
  };

  const setSpeaking = (on) => {
    speakingRef.current = on;
    if (rootRef.current) rootRef.current.classList.toggle('is-speaking', on);
    if (on && wakeRef.current) wakeRef.current();
  };

  const halt = () => {
    cancelAnimationFrame(rafRef.current);
    const a = audioRef.current;
    if (a) { a.onended = null; a.pause(); }
    rawRef.current = 0;
    if (rootRef.current) rootRef.current.style.setProperty('--lvl', '0');
    if (wrapRef.current) wrapRef.current.style.transform = '';
    setJaw(0, true);
    setSpeaking(false);
  };

  const startLoop = () => {
    const analyser = analyserRef.current;
    const buf = new Uint8Array(analyser.fftSize);
    let jaw = 0, slow = 0, lastHit = 0;
    const tick = () => {
      const a = audioRef.current;
      if (!a) return;
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      rawRef.current = rms;
      const target = rms < 0.015 ? 0 : Math.min(1, (rms - 0.015) * 7);
      jaw += (target - jaw) * (target > jaw ? 0.5 : 0.2);
      setJaw(jaw);
      if (rootRef.current) rootRef.current.style.setProperty('--lvl', jaw.toFixed(3));
      // loud hit (rising edge above the recent average) -> shock-wave ring
      slow += (rms - slow) * 0.07;
      const now = performance.now();
      if (rms - slow > 0.06 && now - lastHit > 420) { lastHit = now; pulse(); }
      if (cb.current.shake && wrapRef.current) {
        const s = jaw * jaw * 2.6;
        wrapRef.current.style.transform = s > 0.05 ? `translate3d(${((Math.random() - 0.5) * s).toFixed(2)}px,${((Math.random() - 0.5) * s).toFixed(2)}px,0)` : '';
      }
      cb.current.onFrame && cb.current.onFrame(a.currentTime, a.duration);
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  useImperativeHandle(ref, () => ({
    load(url) {
      halt();
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!ctxRef.current) ctxRef.current = new AC();
      const ctx = ctxRef.current;
      const audio = new Audio();
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous';
      audioRef.current = audio;
      const src = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      analyserRef.current = analyser;
      return new Promise((resolve, reject) => {
        audio.onloadedmetadata = () => resolve(audio.duration);
        audio.onerror = () => reject(new Error('Could not read this audio'));
        audio.src = url;
        audio.load();
      });
    },
    // Called inside a tap: lets the browser (iPhone especially) play this clip later without another tap.
    async unlock() {
      const a = audioRef.current, ctx = ctxRef.current;
      if (ctx && ctx.resume) await ctx.resume();
      if (!a) return;
      try { a.muted = true; await a.play(); a.pause(); a.currentTime = 0; } catch { /* already allowed */ }
      a.muted = false;
    },
    async start() {
      const a = audioRef.current, ctx = ctxRef.current;
      if (!a) return false;
      if (ctx && ctx.resume) await ctx.resume();
      cancelAnimationFrame(rafRef.current);
      a.muted = false;
      a.currentTime = 0;
      a.onended = () => { halt(); cb.current.onEnded && cb.current.onEnded(); };
      try { await a.play(); } catch { return false; }
      setSpeaking(true);
      startLoop();
      return true;
    },
    stop() { halt(); },
    getLevel: () => levelRef.current,
    getTime: () => (audioRef.current ? audioRef.current.currentTime : 0),
    isPlaying: () => speakingRef.current,
  }));

  useEffect(() => () => { halt(); if (ctxRef.current) ctxRef.current.close().catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="ss-skull" ref={rootRef}>
      <span className="ss-halo" aria-hidden="true" />
      <span className="ss-spin" aria-hidden="true" />
      {[0, 1, 2].map(i => <span key={i} className="ss-pulse" ref={el => { pulseRefs.current[i] = el; }} aria-hidden="true" />)}
      <div className="ss-shake" ref={wrapRef}>
        <button type="button" className="ss-face" onClick={() => onTap && onTap()} aria-label="Mr. Skull">
          <img src="/skull-base.png" alt="" className="ss-layer" draggable="false" />
          <canvas ref={eyesRef} width="512" height="512" className="ss-layer" />
          <canvas ref={canvasRef} width="512" height="512" className="ss-layer" />
        </button>
      </div>
    </div>
  );
});

export default StageSkull;
