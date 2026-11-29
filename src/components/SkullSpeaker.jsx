import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLang } from '../i18n/LangContext.jsx';
import { answerOf, byId, chipsFor, logMiss, match, pageInfo, prompts } from '../skull/engine.js';

/*
  Talking skull.
  Main mode: plays /voice/en.mp3 or /voice/ar.mp3; the jaw follows the real audio volume.
  Backup mode (if the mp3 can't play): browser voice with a simulated jaw.
  Everything resets (jaw closed) when speech ends.
*/
// Optional cloned-voice clips made by the Colab notebook. Missing manifest = browser voice is used instead.
let clipsPromise = null;
const loadClips = () => (clipsPromise ||= fetch('/voice/clips/manifest.json')
  .then((r) => r.json())
  .then((m) => (m && Array.isArray(m.en) && Array.isArray(m.ar) ? m : { en: [], ar: [] }))
  .catch(() => ({ en: [], ar: [] })));

export default function SkullSpeaker({ floating = false }) {
  const { t, lang, setLang } = useLang();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [open, setOpen] = useState(false);          // options panel (floating: the whole panel)
  const [bubble, setBubble] = useState('');         // what the skull says / what he heard, as text
  const [typed, setTyped] = useState('');
  const recRef = useRef(null);
  const pendingRef = useRef(null);                   // action waiting for a "yes"
  const clipsRef = useRef({ en: [], ar: [] });       // which cloned-voice clips exist (voice/clips/manifest.json)
  const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const rootRef = useRef(null);
  const rafRef = useRef(0);
  const audioRef = useRef(null);
  const ctxRef = useRef(null);
  const pollRef = useRef(0);

  const canvasRef = useRef(null);
  const eyesRef = useRef(null);          // eye-socket expression layer
  const speakingRef = useRef(false);
  const levelRef = useRef(0);            // current mouth openness 0..1
  const rawRef = useRef(0);              // raw voice loudness (not clipped like the jaw) -> drives the eye expressions
  const sheetRef = useRef(null);
  const frameRef = useRef({ k: 0, t: 0 });

  // Mouth is drawn from 6 pre-made frames (0 = closed ... 5 = wide open), switched about 16 times a second.
  const FRAMES = 6, FX = 170, FY = 376, FW = 200, FH = 136;
  const drawFrame = (k) => {
    const c = canvasRef.current, img = sheetRef.current;
    if (!c || !img || !img.complete) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    ctx.drawImage(img, k * FW, 0, FW, FH, FX, FY, FW, FH);
  };
  // v = 0..1 mouth openness. force=true skips the speed limit (used for closing).
  const setJaw = (v, force) => {
    levelRef.current = v;
    if (!audioRef.current) rawRef.current = v * 0.2;   // backup voice: use the simulated jaw as loudness
    const now = performance.now();
    const k = Math.max(0, Math.min(FRAMES - 1, Math.round(v * (FRAMES - 1))));
    const f = frameRef.current;
    if (k === f.k) return;
    if (!force && now - f.t < 60) return;
    f.k = k; f.t = now;
    drawFrame(k);
  };

  useEffect(() => {
    const img = new Image();
    img.onload = () => drawFrame(0);
    img.src = '/skull-mouth.png';
    sheetRef.current = img;
  }, []);


  // ---- eye-socket expressions ----
  // Subtle and slow on purpose: the brows follow the phrase (not every syllable), so they never flutter with the jaw.
  //   phrase emphasis -> brows lower a little and pinch in; pauses -> they relax; rare loud peaks -> sockets open slightly.
  // Light on the CPU: runs only while speaking (and while settling afterwards), about 30 fps, redraws only when the
  // pose actually changed, and copies only a small patch around each eye.
  const wakeRef = useRef(null);
  useEffect(() => {
    speakingRef.current = speaking;
    if (speaking && wakeRef.current) wakeRef.current();
  }, [speaking]);

  useEffect(() => {
    const canvas = eyesRef.current;
    if (!canvas) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = 160; tmp.height = 100;
    const tctx = tmp.getContext('2d');
    const img = new Image();
    let ready = false;
    img.onload = () => { ready = true; };
    img.src = '/skull-base.png';

    const EYES = [{ cx: 207, cy: 265, sgn: 1 }, { cx: 322, cy: 263, sgn: -1 }];
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const cur = { drop: 0, tilt: 0, squint: 0, wide: 0 };
    const shown = { drop: -1, tilt: -1, squint: -1, wide: -1 };
    let raf = 0, last = 0, lastDraw = 0, running = false, drawn = false;
    let med = 0, long = 0, active = 0;   // analysis state

    const drawEye = (cx, cy, sgn, e) => {
      const sy = 1 - e.squint * 0.3 + e.wide * 0.22, sx = 1 + e.wide * 0.1;
      tctx.globalCompositeOperation = 'source-over';
      tctx.clearRect(0, 0, 160, 100);
      tctx.save();
      tctx.translate(80, 50 + e.drop * 5 - e.wide * 3);
      tctx.rotate(sgn * e.tilt);
      tctx.scale(sx, sy);
      tctx.translate(-cx, -cy);
      tctx.drawImage(img, cx - 90, cy - 60, 180, 120, cx - 90, cy - 60, 180, 120);   // only a small patch
      tctx.restore();
      // soft elliptical edge so the moved patch blends into the untouched skull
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
      if (document.hidden) { running = false; return; }          // tab in background: stop completely
      raf = requestAnimationFrame(loop);
      if (now - lastDraw < 33) return;                           // ~30 fps is plenty for slow brow movement
      const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now; lastDraw = now;
      const talking = speakingRef.current;

      // --- analyse the voice (slow, phrase level) ---
      const e = talking ? rawRef.current / 0.2 : 0;               // typical speech about 0.7
      med  += (e - med)  * (1 - Math.exp(-dt / 0.45));
      long += (e - long) * (1 - Math.exp(-dt / 2.5));
      active += ((talking ? 1 : 0) - active) * (1 - Math.exp(-dt / 0.7));
      const push  = clamp((med - long) / 0.2, 0, 1);               // this phrase is stronger than the recent average
      const quiet = clamp(1 - med / 0.7, 0, 1);                     // pause between phrases
      const peak  = clamp((med - 0.95) / 0.25, 0, 1);              // rare very loud moment

      // --- map to a gentle expression ---
      const calm = 1 - 0.95 * quiet;
      const target = {
        drop:   active * calm * (0.18 + 0.38 * push),
        tilt:   active * calm * (0.05 + 0.09 * push),
        squint: active * calm * (0.15 + 0.28 * push),
        wide:   active * 0.28 * peak,
      };
      const k = 1 - Math.exp(-dt * 3.5);                           // slow, smooth follow
      let delta = 0, moving = false;
      for (const key in cur) {
        cur[key] += (target[key] - cur[key]) * k;
        delta = Math.max(delta, Math.abs(cur[key] - shown[key]));
        if (Math.abs(cur[key]) > 0.004 || Math.abs(target[key] - cur[key]) > 0.004) moving = true;
      }
      if (ready && moving && delta > 0.012) {                      // redraw only when the pose really changed
        ctx.clearRect(0, 0, 512, 512);
        for (const eye of EYES) drawEye(eye.cx, eye.cy, eye.sgn, cur);
        for (const key in cur) shown[key] = cur[key];
        drawn = true;
      } else if (!moving && drawn) {
        ctx.clearRect(0, 0, 512, 512);
        drawn = false;
        for (const key in shown) shown[key] = -1;
      }
      if (!talking && !moving) { running = false; cancelAnimationFrame(raf); }   // fully idle: stop the loop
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

  const stopListening = useCallback(() => {
    const r = recRef.current;
    recRef.current = null;
    if (r) { r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch (e) {} }
    setListening(false);
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    clearInterval(pollRef.current);
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {}
    if (audioRef.current) { audioRef.current.onended = null; audioRef.current.onerror = null; audioRef.current.pause(); audioRef.current = null; }
    rawRef.current = 0;
    setJaw(0, true);
    setSpeaking(false);
  }, []);

  useEffect(() => { stop(); stopListening(); }, [lang, stop, stopListening]);
  useEffect(() => () => { stop(); stopListening(); if (ctxRef.current) ctxRef.current.close().catch(() => {}); }, [stop, stopListening]);

  // Which cloned-voice clips were generated by the Colab notebook (optional; missing file = browser voice is used)
  useEffect(() => { loadClips().then((m) => { clipsRef.current = m; }); }, []);

  // ---- main mode: real audio file, lip-sync from volume ----
  function playAudio(src, onDone, onFail) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctxRef.current) ctxRef.current = new AC();
    const ctx = ctxRef.current;
    ctx.resume && ctx.resume();

    const audio = new Audio(src);
    audio.preload = 'auto';
    audioRef.current = audio;

    const srcNode = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    srcNode.connect(analyser);
    analyser.connect(ctx.destination);

    const buf = new Uint8Array(analyser.fftSize);
    let jaw = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      rawRef.current = rms;
      const target = rms < 0.015 ? 0 : Math.min(1, (rms - 0.015) * 7);   // gate small noise
      jaw += (target - jaw) * (target > jaw ? 0.5 : 0.2);                // quick open, slower close
      setJaw(jaw);
      rafRef.current = requestAnimationFrame(tick);
    };

    audio.onended = () => { stop(); onDone && onDone(); };
    audio.onerror = () => { stop(); onFail && onFail(); };
    const p = audio.play();             // called directly inside the tap (needed on iPhone)
    setSpeaking(true);
    tick();
    if (p && p.catch) p.catch(() => { stop(); onFail && onFail(); });
  }

  // ---- backup mode: built-in browser voice ----
  function playBrowserVoice(text, onDone) {
    const synth = window.speechSynthesis;
    if (!synth || !text) { onDone && onDone(); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'ar' ? 'ar-SA' : 'en-US';
    u.pitch = 0.3; u.rate = 0.85;
    const voices = synth.getVoices().filter(v => v.lang.toLowerCase().startsWith(lang));
    u.voice = voices.find(v => /male|david|daniel|george|alex/i.test(v.name)) || voices[0] || null;
    const finish = () => { stop(); onDone && onDone(); };
    u.onend = finish; u.onerror = finish;
    synth.cancel();
    synth.speak(u);
    setSpeaking(true);

    const start = performance.now();
    const tick = () => {
      const s = (performance.now() - start) / 1000;
      setJaw(Math.min(1, Math.abs(Math.sin(s * 8)) * 0.55 + Math.abs(Math.sin(s * 13.3)) * 0.3));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
    // iPhone Safari sometimes never fires "end", so also watch the speaking flag and a time limit
    const maxMs = Math.max(8000, text.length * 120 / u.rate);
    clearInterval(pollRef.current);
    pollRef.current = setInterval(() => {
      const elapsed = performance.now() - start;
      if ((elapsed > 1500 && !synth.speaking) || elapsed > maxMs) finish();
    }, 400);
  }

  // Say something: cloned-voice clip if it exists, otherwise the browser voice. Also shows it as text.
  function say(id, text, onDone) {
    stop();
    setBubble(text);
    const done = () => onDone && onDone();
    if (id && clipsRef.current[lang] && clipsRef.current[lang].includes(id)) {
      try { playAudio(`/voice/clips/${id}.${lang}.mp3`, done, () => playBrowserVoice(text, done)); return; }
      catch (e) { console.error(e); stop(); }
    }
    playBrowserVoice(text, done);
  }

  // The opening: your two recorded voices. When it finishes, the options appear.
  function playIntro() {
    stopListening();
    stop();
    setOpen(true);
    setBubble(t('home.skull.script'));
    const done = () => {
      setBubble(answerOf({ answer: prompts.options }, lang));
      const id = 'options_prompt';
      if (clipsRef.current[lang] && clipsRef.current[lang].includes(id)) {
        try { playAudio(`/voice/clips/${id}.${lang}.mp3`, null, null); } catch (e) { stop(); }
      }
    };
    try { playAudio(`/voice/${lang}.mp3`, done, () => playBrowserVoice(t('home.skull.script'), done)); }
    catch (e) { console.error(e); stop(); playBrowserVoice(t('home.skull.script'), done); }
  }

  function describePage() {
    const p = pageInfo(pathname);
    say(p.id, p[lang] || p.en);
  }

  function run(action, it) {
    if (!action) return;
    switch (action.type) {
      case 'describe': describePage(); break;
      case 'go':
        if (action.to === pathname) { describePage(); break; }
        try { sessionStorage.setItem('skullArrive', '1'); } catch (e) {}
        stop(); nav(action.to); break;
      case 'scroll':
        if (pathname !== action.to) { try { sessionStorage.setItem('skullScroll', action.hash); } catch (e) {} nav(action.to); }
        else document.getElementById(action.hash)?.scrollIntoView({ behavior: 'smooth' });
        break;
      case 'lang': setLang(action.to); break;
      case 'intro': playIntro(); break;
      case 'stop': stop(); stopListening(); break;
      case 'options': setOpen(true); break;
      case 'confirm':
        if (pendingRef.current) { const a = pendingRef.current; pendingRef.current = null; run(a); }
        else say(null, answerOf(byId('help_me'), lang));
        break;
      default: break;
    }
  }

  // One entry point for everything the person does: a tapped option or a spoken / typed sentence.
  function handle(it, heard) {
    setOpen(true);
    if (!it) {
      if (heard) logMiss(heard, lang);
      const f = prompts.fallback;
      say(f.id, f[lang] || f.en);
      return;
    }
    if (!(it.action && it.action.type === 'confirm')) pendingRef.current = it.followup || null;
    const text = answerOf(it, lang);
    if (text && !(it.action && it.action.type === 'lang')) {
      say(it.id, text);              // answer first (text + voice) ...
      if (it.action) run(it.action, it);   // ... and act at once (scroll, show options)
    } else run(it.action, it);
  }

  function ask(sentence) {
    const s = sentence.trim();
    if (!s) return;
    setBubble('“' + s + '”');
    handle(match(s), s);
  }

  // ---- press to talk (browser speech recognition; no key, no cost) ----
  function listen() {
    stop();
    if (!SR) { setOpen(true); setBubble(t('home.skull.nomic')); return; }
    if (listening) { stopListening(); return; }
    const r = new SR();
    recRef.current = r;
    r.lang = lang === 'ar' ? 'ar-EG' : 'en-US';
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    r.onresult = (e) => {
      let txt = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        txt += e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText = txt;
      }
      setBubble('“' + txt + '”');
    };
    r.onerror = (e) => {
      recRef.current = null; setListening(false);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setBubble(t('home.skull.micdenied'));
      else if (e.error === 'no-speech') setBubble(t('home.skull.nospeech'));
      else if (e.error !== 'aborted') setBubble(t('home.skull.micfail'));
    };
    r.onend = () => {
      recRef.current = null; setListening(false);
      if (finalText) ask(finalText);
    };
    try {
      r.start();
      setListening(true); setOpen(true);
      setBubble(prompts.listening[lang] || prompts.listening.en);
    } catch (e) { recRef.current = null; setListening(false); }
  }

  // Arriving on a page because the skull took you here: he describes it (and scrolls if asked to).
  useEffect(() => {
    let arrive = false, scroll = null;
    try {
      arrive = sessionStorage.getItem('skullArrive') === '1';
      scroll = sessionStorage.getItem('skullScroll');
      sessionStorage.removeItem('skullArrive'); sessionStorage.removeItem('skullScroll');
    } catch (e) {}
    if (!scroll && !arrive) return;
    setOpen(true);
    loadClips().then((m) => {
      clipsRef.current = m;
      if (scroll) {
        setTimeout(() => document.getElementById(scroll)?.scrollIntoView({ behavior: 'smooth' }), 350);
        const it = byId('how_it_works');
        say(it.id, answerOf(it, lang));
      } else describePage();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chips = chipsFor(pathname);
  const state = listening ? ' is-listening' : speaking ? ' is-speaking' : '';

  const controls = (
    <>
      <div className="skull-actions">
        <button type="button" className={'btn skull-btn skull-mic' + (listening ? ' is-on' : ' btn-primary')}
          onClick={listen} aria-pressed={listening}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
          {listening ? t('home.skull.listening') : t('home.skull.talk')}
        </button>
        {speaking
          ? <button type="button" className="btn btn-ghost skull-btn" onClick={stop}>{t('home.skull.stop')}</button>
          : <button type="button" className="btn btn-ghost skull-btn" onClick={playIntro}>{t('home.skull.intro')}</button>}
      </div>

      {open && (
        <div className="skull-panel" role="region" aria-live="polite">
          {bubble && <p className="skull-bubble">{bubble}</p>}
          <div className="skull-chips">
            {chips.map((it) => (
              <button type="button" key={it.id} className="skull-chip"
                onClick={() => { setBubble('“' + (it.chip[lang] || it.chip.en) + '”'); handle(it); }}>
                {it.chip[lang] || it.chip.en}
              </button>
            ))}
          </div>
          {!SR && (
            <form className="skull-type" onSubmit={(e) => { e.preventDefault(); ask(typed); setTyped(''); }}>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('home.skull.type')} />
              <button type="submit" className="btn btn-ghost btn-sm">{t('home.skull.send')}</button>
            </form>
          )}
        </div>
      )}
    </>
  );

  const face = (
    <div className="skull-frame">
      <img src="/skull-base.png" alt="" className="skull-layer" />
      <canvas ref={eyesRef} width="512" height="512" className="skull-layer" />
      <canvas ref={canvasRef} width="512" height="512" className="skull-layer" />
    </div>
  );

  if (floating) {
    return (
      <div className={'skull skull-float' + state + (open ? ' is-open' : '')} ref={rootRef}>
        {open && (
          <div className="skull-float-card">
            <button type="button" className="skull-close" onClick={() => { stop(); stopListening(); setOpen(false); }} aria-label={t('home.skull.close')}>×</button>
            {controls}
          </div>
        )}
        <button type="button" className="skull-fab" aria-label={t('home.skull.open')}
          onClick={() => { if (open) { stop(); stopListening(); setOpen(false); } else { setOpen(true); setBubble(answerOf(byId('help_me'), lang)); } }}>
          {face}
        </button>
      </div>
    );
  }

  return (
    <div className={'skull' + state} ref={rootRef}>
      {face}
      {controls}
    </div>
  );
}
