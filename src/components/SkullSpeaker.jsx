import FireRing from './FireRing.jsx';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLang } from '../i18n/LangContext.jsx';
import { loadManifest, availableIntents, welcomeFor, prompts, groupInfo, shownToUsers } from '../skull/engine.js';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import { useSkullVisibility } from '../hooks/useSkullVisibility.js';

/*
  Talking skull.
  Click the skull itself -> the welcome clip plays (click again while he speaks to silence him) -> then the replies appear
  in ONE compact "Choose a question" button that opens a full-screen sheet (categories -> questions). The sheet is fixed to the
  screen (rendered outside the page) and scrolls inside itself, so it never pushes, scrolls or overlaps the homepage text.
  Activation is remembered for the browser SESSION only (sessionStorage): moving between pages and coming back keeps the skull
  active (no need to press again); closing the browser/tab starts a new session and the skull must be pressed again. While he speaks there is no text: an animated ring around the skull
  pulses with the real voice volume.
  Each reply plays its clip from /voice/clips (listed by the skull engine from brain.json + manifest.json).
  No clips in the folder -> "No voice available". The jaw follows the real audio volume; it closes when speech ends.
*/
const KEY = 'skull_activated';
const wasActivated = () => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } };
const markActivated = () => { try { sessionStorage.setItem(KEY, '1'); } catch { /* private mode: just not remembered */ } };

const Chev = () => (
  <svg className="skull-flip" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
);
const Down = () => (
  <svg className="skull-down" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
);
const Back = () => (
  <svg className="skull-flip skull-back-ic" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M7 1L3 5l4 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
);
const Eye = ({ off }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    {off && <path d="M3 3l18 18" />}
  </svg>
);
const Play = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z" fill="currentColor" /></svg>
);

// Face presets. The brow/eye-socket poses are PRE-MADE FRAMES (public/skull-brows.webp, like the jaw), not a live warp,
// so nothing is ever cut or shifted out of place. row = which pose strip, hold = how strongly the pose is held while he speaks (0..1),
// k = how much the phrase emphasis adds on top. Keep these low: small movements look alive, big ones look like over-acting.
const MOODS = {
  calm:      { row: 0, hold: 0.20, k: 0.60 },
  stern:     { row: 0, hold: 0.60, k: 0.40 },
  angry:     { row: 1, hold: 0.65, k: 0.35 },
  menace:    { row: 2, hold: 0.70, k: 0.25 },
  sad:       { row: 3, hold: 0.60, k: 0.25 },
  surprised: { row: 4, hold: 0.60, k: 0.30 },
};
// Sheet layout: one row per pose, 9 strengths per row (weak -> full; each step is a motion-interpolated frame, so the brows really
// travel instead of cross-fading). Strength 0 = nothing drawn (the plain skull shows).
const BROW_LV = 9, BX = 145, BY = 203, BW = 240, BH = 120;


// ---- smart brows: clip analysis ----
// Each voice clip is decoded once and scanned (50 frames/second) for what a face would react to:
//   hold = is he actually speaking (pauses relax the brows)   push = accented word (energy onset + pitch above his usual)
//   rise = pitch climbing (questions, rhetorical lift) -> a quick "surprised" lift of the brows
// Results are cached per clip. Because the whole clip is known in advance, the brows can start moving slightly BEFORE the sound.
const HOP = 0.02, LEAD = 0.07;
const planCache = new Map();
const cl = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function smoothArr(a, sec) {                       // one-pole smoothing (forward + backward = no lag)
  const k = 1 - Math.exp(-HOP / sec), out = new Float32Array(a.length);
  let y = a[0] || 0; for (let i = 0; i < a.length; i++) { y += (a[i] - y) * k; out[i] = y; }
  y = out[out.length - 1] || 0; for (let i = out.length - 1; i >= 0; i--) { y += (out[i] - y) * k; out[i] = y; }
  return out;
}
function analyseBuffer(buf) {
  const sr = buf.sampleRate, ch = buf.getChannelData(0);
  const dec = Math.max(1, Math.round(sr / 11025)), fs = sr / dec;     // work at ~11 kHz: plenty for voice pitch
  const x = new Float32Array(Math.floor(ch.length / dec));
  for (let i = 0; i < x.length; i++) { let a = 0; for (let d = 0; d < dec; d++) a += ch[i * dec + d]; x[i] = a / dec; }
  const hop = Math.round(HOP * fs), win = 640, n = Math.max(2, Math.floor((x.length - win) / hop));
  const lagMin = Math.floor(fs / 400), lagMax = Math.min(Math.floor(fs / 70), win - 1);
  const e = new Float32Array(n), st = new Float32Array(n), voiced = new Uint8Array(n);
  const hz = [];
  for (let f = 0; f < n; f++) {
    const o = f * hop; let sum = 0;
    for (let i = 0; i < win; i++) sum += x[o + i] * x[o + i];
    e[f] = Math.sqrt(sum / win);
    if (e[f] < 0.012) continue;
    let best = 0, bl = 0, prev = 0;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      let c = 0, a2 = 0; const m = win - lag;
      for (let i = 0; i < m; i += 2) { c += x[o + i] * x[o + i + lag]; a2 += x[o + i + lag] * x[o + i + lag]; }
      const r = c / Math.sqrt((sum * m / win) * a2 + 1e-9);
      if (r > best && r >= prev) { best = r; bl = lag; }
      prev = r;
    }
    if (best > 0.45 && bl) { voiced[f] = 1; st[f] = 12 * Math.log2(fs / bl / 110); hz.push(st[f]); }
  }
  const sorted = [...hz].sort((a, b) => a - b);
  const med = sorted.length ? sorted[sorted.length >> 1] : 0;
  const sp = Math.max(1.5, sorted.length ? (sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)]) : 4);
  const sortedE = [...e].sort((a, b) => a - b), ref = Math.max(0.02, sortedE[Math.floor(n * 0.92)]);
  const en = new Float32Array(n); for (let f = 0; f < n; f++) en[f] = cl(e[f] / ref, 0, 1.4);
  // pitch contour: fill unvoiced gaps by holding the last value, then smooth
  const pc = new Float32Array(n); let last = med;
  for (let f = 0; f < n; f++) { if (voiced[f]) last = st[f]; pc[f] = last - med; }
  const pcs = smoothArr(pc, 0.08);
  const fast = smoothArr(en, 0.05), slow = smoothArr(en, 0.6);
  const hold = new Float32Array(n), push = new Float32Array(n), rise = new Float32Array(n);
  const lagF = Math.round(0.3 / HOP);
  for (let f = 0; f < n; f++) {
    hold[f] = cl(fast[f] / 0.35, 0, 1);
    const onset = cl((fast[f] - slow[f]) / 0.3, 0, 1);
    const high = voiced[f] ? cl((pcs[f] - 0.25 * sp) / (0.5 * sp), 0, 1) : 0;
    push[f] = cl(0.7 * onset + 0.6 * high, 0, 1) * hold[f];
    const slope = f >= lagF ? pcs[f] - pcs[f - lagF] : 0;
    rise[f] = voiced[f] ? cl((slope - 0.25 * sp) / (0.5 * sp), 0, 1) : 0;
  }
  return { n, hop: HOP, hold: smoothArr(hold, 0.12), push: smoothArr(push, 0.06), rise: smoothArr(rise, 0.1) };
}
function analyseClip(url, ctx) {
  if (planCache.has(url)) return planCache.get(url);
  const p = fetch(url).then(r => r.arrayBuffer())
    .then(ab => new Promise((res, rej) => { const q = ctx.decodeAudioData(ab, res, rej); if (q && q.then) q.then(res, rej); }))
    .then(analyseBuffer)
    .catch(() => null);                                       // anything fails -> the live analysis below takes over
  planCache.set(url, p);
  return p;
}

/*
  Home page: <SkullSpeaker />.
  Admin speeches page: <SkullSpeaker stageOnly ref={r} onPlayingChange={fn} /> -> only the animated skull;
  the page starts clips with r.current.play(item) (call it directly from the tap) and the skull itself silences.
*/
function SkullSpeaker({ stageOnly = false, fireRing = false, onPlayingChange }, apiRef) {
  const { t, lang } = useLang();
  const { user } = useAuth();
  const isAdmin = !!user && ADMIN_EMAILS.includes((user.email || '').toLowerCase());
  const { show, loaded: visLoaded, setShown } = useSkullVisibility();
  const [speaking, setSpeaking] = useState(false);
  const [manifest, setManifest] = useState(null);
  const [menuOpen, setMenuOpen] = useState(wasActivated);   // already activated earlier in this session -> go straight to the picker
  const [pickerOpen, setPickerOpen] = useState(false);       // floating picker open/closed
  const [cat, setCat] = useState(null);       // open category inside the picker (null = category list)
  const [closing, setClosing] = useState(false);
  const bgRef = useRef(null);
  const [noVoice, setNoVoice] = useState(false);
  const rootRef = useRef(null);
  const stageRef = useRef(null);         // carries --lvl (voice volume 0..1) for the animated ring
  const rafRef = useRef(0);
  const audioRef = useRef(null);
  const ctxRef = useRef(null);

  const canvasRef = useRef(null);
  const eyesRef = useRef(null);          // eye-socket expression layer
  const speakingRef = useRef(false);
  const moodRef = useRef('calm');         // facial mood of the reply being played
  const levelRef = useRef(0);            // current mouth openness 0..1
  const rawRef = useRef(0);              // raw voice loudness (not clipped like the jaw) -> drives the eye expressions
  const sheetRef = useRef(null);
  const frameRef = useRef({ k: 0, t: 0 });
  const planRef = useRef(null);          // analysed brow plan of the clip being played (null = live analysis)

  // Mouth is drawn from 11 pre-made frames (0 = closed ... 10 = wide open; every other one is motion-interpolated), switched up to ~25 times a second.
  const FRAMES = 11, FX = 170, FY = 376, FW = 200, FH = 136;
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
    if (!force && now - f.t < 40) return;
    f.k = k; f.t = now;
    drawFrame(k);
  };

  useEffect(() => {
    const img = new Image();
    img.onload = () => drawFrame(0);
    img.src = '/skull-mouth.png?v=2';
    sheetRef.current = img;
  }, []);


  // ---- eye-socket expressions ----
  // Subtle and slow on purpose: the brows follow the phrase (not every syllable), so they never flutter with the jaw.
  //   phrase emphasis -> brows lower a little and pinch in; pauses -> they relax; rare loud peaks -> sockets open slightly.
  // Light on the CPU: runs only while speaking (and while settling afterwards), about 30 fps, redraws only when the
  // pose actually changed, and copies only a small patch around each eye.
  const wakeRef = useRef(null);
  useEffect(() => {
    let demo = null; try { demo = new URLSearchParams(window.location.search).get('demo'); } catch { /* ignore */ }
    if (demo && MOODS[demo]) return;                      // demo mode keeps the eyes posed
    speakingRef.current = speaking;
    if (speaking && wakeRef.current) wakeRef.current();
  }, [speaking]);

  useEffect(() => {
    const canvas = eyesRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const img = new Image();
    let ready = false;
    img.onload = () => { ready = true; };
    img.src = '/skull-brows.webp?v=2';

    // Demo: open the site with ?demo=angry (or menace / sad / surprised / stern) -> the eyes hold that mood without any voice clip
    let demo = null; try { demo = new URLSearchParams(window.location.search).get('demo'); } catch { /* ignore */ }
    if (demo && MOODS[demo]) { moodRef.current = demo; speakingRef.current = true; rawRef.current = 0.14; }
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    let lvl = 0, alt = 0, shownLvl = -1, shownAlt = -1, shownMood = '';
    let raf = 0, last = 0, lastDraw = 0, running = false;
    let med = 0, long = 0, active = 0;   // live-analysis state (used only until the clip analysis is ready)

    // Draw the pose for strength 0..1: blend the two nearest pre-made frames (smooth, no jumps).
    // Draw the pose for strength 0..1: blend the two nearest pre-made frames (smooth, no jumps).
    const paint = (row, v, w = 1, clear = true) => {
      if (clear) ctx.clearRect(0, 0, 512, 512);
      const pos = clamp(v, 0, 1) * BROW_LV, i0 = Math.floor(pos), f = pos - i0;
      const put = (i, a) => {
        a *= w;
        if (i < 1 || i > BROW_LV || a <= 0.003) return;
        ctx.globalAlpha = a;
        ctx.drawImage(img, (i - 1) * BW, row * BH, BW, BH, BX, BY, BW, BH);
      };
      put(i0, 1);
      put(i0 + 1, f);
      ctx.globalAlpha = 1;
    };

    const loop = (now) => {
      if (document.hidden) { running = false; return; }          // tab in background: stop completely
      raf = requestAnimationFrame(loop);
      if (now - lastDraw < 33) return;                           // ~30 fps is plenty for brow movement
      const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now; lastDraw = now;
      const talking = speakingRef.current;
      active += ((talking ? 1 : 0) - active) * (1 - Math.exp(-dt / 0.8));

      // --- where is the voice right now? ---
      let push, calmF, rise = 0, attack = 2.5;
      const plan = planRef.current, au = audioRef.current;
      if (plan && au && talking) {
        // smart mode: read the pre-analysed clip a few ms ahead of the sound
        const fp = clamp((au.currentTime + LEAD) / plan.hop, 0, plan.n - 1), i = Math.floor(fp), j = Math.min(plan.n - 1, i + 1), fr = fp - i;
        const g = (a) => a[i] + (a[j] - a[i]) * fr;
        push = g(plan.push) * 1.25; rise = g(plan.rise); calmF = 0.1 + 0.9 * g(plan.hold); attack = 6;
      } else {
        // live fallback: slow loudness analysis
        const e = talking ? rawRef.current / 0.2 : 0;             // typical speech about 0.7
        med  += (e - med)  * (1 - Math.exp(-dt / 0.5));
        long += (e - long) * (1 - Math.exp(-dt / 2.5));
        push = clamp((med - long) / 0.25, 0, 1);
        calmF = 1 - 0.9 * clamp(1 - med / 0.7, 0, 1);
      }

      const M = MOODS[moodRef.current] || MOODS.calm;
      const target = active * clamp(M.hold * (0.6 + 0.4 * calmF) + M.k * push * calmF, 0, 1);
      lvl += (target - lvl) * (1 - Math.exp(-dt * (target > lvl ? attack : 2.5)));
      // rising pitch (question / lift) -> brief surprised-lift layered over the mood pose
      const altT = moodRef.current === 'surprised' ? 0 : active * clamp(rise * calmF, 0, 1) * 0.9;
      alt += (altT - alt) * (1 - Math.exp(-dt * (altT > alt ? 7 : 3)));

      const moving = lvl > 0.004 || alt > 0.004 || Math.abs(target - lvl) > 0.004;
      if (ready && (moving || shownLvl > 0 || shownAlt > 0) &&
          (Math.abs(lvl - shownLvl) > 0.01 || Math.abs(alt - shownAlt) > 0.02 || shownMood !== moodRef.current)) {
        if (lvl <= 0.004 && alt <= 0.004) { ctx.clearRect(0, 0, 512, 512); lvl = 0; alt = 0; shownLvl = 0; shownAlt = 0; }
        else {
          paint(M.row, lvl);
          if (alt > 0.02) paint(4, 0.35 + 0.55 * alt, Math.min(1, alt * 1.4), false);
          shownLvl = lvl; shownAlt = alt;
        }
        shownMood = moodRef.current;
      }
      if (!talking && !moving) { running = false; cancelAnimationFrame(raf); }   // fully idle: stop the loop
    };
    const wake = () => {
      if (running) return;
      running = true; last = 0;
      raf = requestAnimationFrame(loop);
    };
    wakeRef.current = wake;
    if (demo && MOODS[demo]) wake();
    const onVis = () => { if (!document.hidden && speakingRef.current) wake(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelAnimationFrame(raf); running = false; wakeRef.current = null; document.removeEventListener('visibilitychange', onVis); };
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (audioRef.current) { audioRef.current.onended = null; audioRef.current.onerror = null; audioRef.current.pause(); audioRef.current = null; }
    rawRef.current = 0; planRef.current = null;
    if (stageRef.current) stageRef.current.style.setProperty('--lvl', '0');
    setJaw(0, true);
    setSpeaking(false);
  }, []);

  // clips list (read once; the engine only offers replies whose file exists)
  useEffect(() => {
    let on = true;
    loadManifest().then(m => { if (on) setManifest(m); });
    return () => { on = false; };
  }, []);
  // every reply that has a clip, flagged with whether regular users can see it; users get only the visible ones, the admin gets all
  const items = useMemo(() => {
    if (!manifest) return [];
    return availableIntents(manifest, lang)
      .map(it => ({ ...it, shown: shownToUsers(it, show) }))
      .filter(it => isAdmin || it.shown);
  }, [manifest, lang, show, isAdmin]);
  // replies grouped by category (labels and order come from brain.json -> groups)
  const groups = useMemo(() => {
    const map = new Map();
    for (const it of items) {
      const g = it.group || 'Other';
      if (!map.has(g)) map.set(g, []);
      map.get(g).push(it);
    }
    return [...map]
      .map(([id, list]) => ({ id, label: groupInfo(id, lang).label, order: groupInfo(id, lang).order, list }))
      .sort((a, b) => a.order - b.order);
  }, [items, lang]);

  // language switch: silence and start over
  useEffect(() => { stop(); setMenuOpen(wasActivated()); setPickerOpen(false); setCat(null); setNoVoice(false); }, [lang, stop]);

  // The picker is a pop-up box above the page. While it is open the page behind must not move at all:
  // touches / wheel are blocked everywhere except inside the list itself, and even there when it is already at its top/bottom
  // (otherwise the phone passes the rest of the swipe on to the website behind). Escape closes it.
  useEffect(() => {
    if (!pickerOpen) return;
    const bg = bgRef.current;
    const onKey = (e) => { if (e.key === 'Escape') closePicker(); };
    document.addEventListener('keydown', onKey);
    if (!bg) return () => document.removeEventListener('keydown', onKey);
    let sy = 0;
    const scroller = (t) => (t && t.closest ? t.closest('.skull-sheet-body') : null);
    const blocked = (el, dir) => {                       // dir > 0: content wants to move down (finger down / wheel up)
      if (!el || el.scrollHeight <= el.clientHeight + 1) return true;
      const atTop = el.scrollTop <= 0, atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      return (atTop && dir > 0) || (atBottom && dir < 0);
    };
    const onStart = (e) => { sy = e.touches[0].clientY; };
    const onMove = (e) => { if (blocked(scroller(e.target), e.touches[0].clientY - sy)) e.preventDefault(); };
    const onWheel = (e) => { if (blocked(scroller(e.target), -e.deltaY)) e.preventDefault(); };
    bg.addEventListener('touchstart', onStart, { passive: true });
    bg.addEventListener('touchmove', onMove, { passive: false });
    bg.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      document.removeEventListener('keydown', onKey);
      bg.removeEventListener('touchstart', onStart);
      bg.removeEventListener('touchmove', onMove);
      bg.removeEventListener('wheel', onWheel);
    };
  }, [pickerOpen]);

  // ---- play one clip, lip-sync from volume ----
  function play(url, { onDone, onFail, mood } = {}) {
    stop();
    let forced = null; try { forced = new URLSearchParams(window.location.search).get('mood'); } catch { /* ignore */ }
    moodRef.current = (forced && MOODS[forced] && forced) || mood || 'calm';   // ?mood=angry in the address forces a mood (testing)
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctxRef.current) ctxRef.current = new AC();
    const ctx = ctxRef.current;
    ctx.resume && ctx.resume();

    const audio = new Audio(url);
    audio.preload = 'auto';
    audioRef.current = audio;

    const src = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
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
      if (stageRef.current) stageRef.current.style.setProperty('--lvl', jaw.toFixed(2));
      rafRef.current = requestAnimationFrame(tick);
    };

    analyseClip(url, ctx).then(plan => { if (plan && audioRef.current === audio) planRef.current = plan; });   // smart brows kick in as soon as the clip is analysed

    const fail = () => { if (audioRef.current !== audio) return; stop(); onFail && onFail(); };
    audio.onended = () => { stop(); onDone && onDone(); };
    audio.onerror = fail;
    const p = audio.play();             // called directly inside the tap (needed on iPhone)
    setSpeaking(true);
    tick();
    if (p && p.catch) p.catch(fail);
  }

  // leaving the page while he talks: silence him and free the audio engine
  useEffect(() => () => {
    stop();
    if (ctxRef.current && ctxRef.current.close) ctxRef.current.close().catch(() => {});
    ctxRef.current = null;
  }, [stop]);

  useImperativeHandle(apiRef, () => ({
    play: (it) => play(it.url, { mood: it.mood, onDone: () => onPlayingChange?.(null), onFail: () => onPlayingChange?.(null, it) }),
    stop: () => { stop(); onPlayingChange?.(null); },
    audio: () => audioRef.current,          // lets the speeches page sync its text with the voice
  }));

  const openMenu = () => setMenuOpen(true);

  const openPicker = () => { setCat(null); setClosing(false); setPickerOpen(true); };

  // One press = one step:  activate (welcome voice, once per session)  ->  silence (while he speaks)  ->  options (when he is quiet).
  function toggle() {
    if (stageOnly) {                                    // speeches page: silence, or open the same options sheet as the home page
      if (speaking) { stop(); onPlayingChange?.(null); return; }
      if (items.length || welcomeFor(manifest, lang)) openPicker();
      return;
    }
    if (speaking) { stop(); openMenu(); return; }       // press 2: silence only (the next press opens the questions)
    setNoVoice(false);
    setPickerOpen(false); setCat(null);
    if (!items.length) { setMenuOpen(false); setNoVoice(true); return; }
    if (menuOpen) { openPicker(); return; }             // already welcomed in this session -> straight to the questions
    markActivated();                                    // remembered until the browser/tab is closed
    const w = welcomeFor(manifest, lang);
    if (!w) { openMenu(); return; }
    play(w.url, { mood: w.mood, onDone: openMenu, onFail: openMenu });
  }

  function ask(it) {
    setNoVoice(false);
    setPickerOpen(false); setCat(null);
    if (stageOnly) {                                    // speeches page: tell the page which speech starts (it shows its captions)
      onPlayingChange?.(it.id);
      play(it.url, { mood: it.mood, onDone: () => onPlayingChange?.(null), onFail: () => onPlayingChange?.(null, it) });
      return;
    }
    play(it.url, { mood: it.mood, onDone: openMenu, onFail: () => { openMenu(); setNoVoice(true); } });
  }

  const openGroup = groups.find(g => g.id === cat);
  function closePicker() {                                // short fade-out, then really close
    if (closing) return;
    setClosing(true);
    setTimeout(() => { setPickerOpen(false); setCat(null); setClosing(false); }, 170);
  }

  return (
    <div className={'skull' + (speaking ? ' is-speaking' : '')} ref={rootRef}>
      <div className="skull-stage" ref={stageRef}>
        {fireRing && <FireRing active={speaking} stageRef={stageRef} />}
        <span className="skull-ring" aria-hidden="true" />
        <span className="skull-wave" aria-hidden="true" />
        <span className="skull-wave w2" aria-hidden="true" />
        <button
          type="button"
          className="skull-frame skull-hit"
          onClick={toggle}
          disabled={!manifest || !visLoaded}
          aria-label={speaking ? t('home.skull.stop') : t('home.skull.talk')}
        >
          <img src="/skull-base.png" alt="" className="skull-layer" draggable="false" />
          <canvas ref={eyesRef} width="512" height="512" className="skull-layer" />
          <canvas ref={canvasRef} width="512" height="512" className="skull-layer" />
        </button>
      </div>
      {!stageOnly && (<>
      <div className="skull-panel" aria-live="polite">
        {speaking && (
          <p className="skull-status"><span className="skull-eq" aria-hidden="true"><i /><i /><i /><i /><i /></span>{t('home.skull.tapstop')}</p>
        )}
        {!speaking && menuOpen && groups.length > 0 && !noVoice && (
          <>
            <p className="skull-hint">{prompts(lang).prompt}</p>
            <p className="skull-sub">{t('home.skull.sub')}</p>
          </>
        )}
        {!speaking && noVoice && <p className="skull-none">{t('home.skull.none')}</p>}
        {!speaking && !menuOpen && !noVoice && <p className="skull-hint">{t('home.skull.hint')}</p>}
      </div>
      {/* Smart question box: locked for now (coming soon) */}
      <div className="skull-ask is-locked" aria-disabled="true">
        <svg className="skull-ask-lock" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
        <input type="text" className="skull-ask-input" placeholder={t('home.skull.ask.ph')} disabled tabIndex={-1} aria-label={t('home.skull.ask.ph')} />
        <span className="skull-ask-badge">{t('home.skull.ask.soon')}</span>
      </div>
      </>)}
      {pickerOpen && !speaking && createPortal(
        <div className={'skull-sheet-bg' + (closing ? ' out' : '')} ref={bgRef} onClick={closePicker}>
          <div className="skull-sheet" role="dialog" aria-modal="true" aria-label={t('home.skull.choose')} onClick={(e) => e.stopPropagation()}>
            <div className="skull-sheet-head">
              {openGroup ? (
                <button type="button" className="skull-sheet-back" onClick={() => setCat(null)}><Back /><span>{openGroup.label}</span></button>
              ) : (
                <span className="skull-sheet-title">{t('home.skull.choose')}</span>
              )}
              <button type="button" className="skull-sheet-x" onClick={closePicker} aria-label="Close">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
              </button>
            </div>
            <div className="skull-sheet-body" key={cat || 'cats'}>
              {!openGroup && stageOnly && welcomeFor(manifest, lang) && (
                <button type="button" className="skull-row" onClick={() => { const w = welcomeFor(manifest, lang); ask({ id: 'welcome', url: w.url, mood: w.mood }); }}>
                  <Play /><span className="skull-row-l">{t('speeches.welcome')}</span>
                </button>
              )}
              {!openGroup ? groups.map(g => (
                <button key={g.id} type="button" className="skull-row" onClick={() => setCat(g.id)}>
                  <span className="skull-row-l">{g.label}</span>
                  <span className="skull-cat-n">{g.list.length}</span>
                  <Chev />
                </button>
              )) : (
                <>
                  {isAdmin && (
                    <div className="skull-admin-bar">
                      <span>{t('home.skull.adminbar')}</span>
                      <button type="button" onClick={() => setShown(openGroup.list.map(x => x.id), true)}>{t('home.skull.showall')}</button>
                      <button type="button" onClick={() => setShown(openGroup.list.map(x => x.id), false)}>{t('home.skull.hideall')}</button>
                    </div>
                  )}
                  {openGroup.list.map(it => (
                    <div key={it.id} className={'skull-qrow' + (isAdmin && !it.shown ? ' is-hidden' : '')}>
                      <button type="button" className="skull-q" onClick={() => ask(it)}>
                        <Play /><span>{it.chip}</span>
                        {isAdmin && !it.shown && <em className="skull-admin-tag">{t('home.skull.adminonly')}</em>}
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          className={'skull-eye' + (it.shown ? ' on' : '')}
                          onClick={() => setShown(it.id, !it.shown)}
                          aria-pressed={it.shown}
                          title={it.shown ? t('home.skull.hide') : t('home.skull.show')}
                          aria-label={it.shown ? t('home.skull.hide') : t('home.skull.show')}
                        >
                          <Eye off={!it.shown} />
                        </button>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

export default forwardRef(SkullSpeaker);
