import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

// Face presets. k = how strongly the voice drives the brows; add = fixed pose held while he speaks.
// drop = brows lower, tilt = + angry / - sad (inner brows), squint = sockets narrow, wide = sockets open.
const MOODS = {
  calm:      { k: 1,   add: { drop: 0,    tilt: 0,     squint: 0,    wide: 0 } },
  stern:     { k: 1,   add: { drop: 0.35, tilt: 0.10,  squint: 0.25, wide: 0 } },
  angry:     { k: 1.2, add: { drop: 0.80, tilt: 0.28,  squint: 0.55, wide: 0 } },
  menace:    { k: 0.6, add: { drop: 0.55, tilt: 0.18,  squint: 0.80, wide: 0 } },
  sad:       { k: 0.5, add: { drop: 0.20, tilt: -0.24, squint: 0.15, wide: 0 } },
  surprised: { k: 0.6, add: { drop: -0.40, tilt: 0,    squint: 0,    wide: 0.90 } },
};

export default function SkullSpeaker() {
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
    let demo = null; try { demo = new URLSearchParams(window.location.search).get('demo'); } catch { /* ignore */ }
    if (demo && MOODS[demo]) return;                      // demo mode keeps the eyes posed
    speakingRef.current = speaking;
    if (speaking && wakeRef.current) wakeRef.current();
  }, [speaking]);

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

    // Demo: open the site with ?demo=angry (or menace / sad / surprised / stern) -> the eyes hold that mood without any voice clip
    let demo = null; try { demo = new URLSearchParams(window.location.search).get('demo'); } catch { /* ignore */ }
    if (demo && MOODS[demo]) { moodRef.current = demo; speakingRef.current = true; rawRef.current = 0.14; }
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
      tctx.translate(80, 50 + e.drop * 9 - e.wide * 6);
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
      const M = MOODS[moodRef.current] || MOODS.calm;
      const base = {
        drop:   calm * (0.18 + 0.38 * push),
        tilt:   calm * (0.05 + 0.09 * push),
        squint: calm * (0.15 + 0.28 * push),
        wide:   0.28 * peak,
      };
      const target = {};
      for (const key in base) target[key] = active * clamp(base[key] * M.k + M.add[key], -1, 1.2);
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
    if (demo && MOODS[demo]) wake();
    const onVis = () => { if (!document.hidden && speakingRef.current) wake(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelAnimationFrame(raf); running = false; wakeRef.current = null; document.removeEventListener('visibilitychange', onVis); };
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (audioRef.current) { audioRef.current.onended = null; audioRef.current.onerror = null; audioRef.current.pause(); audioRef.current = null; }
    rawRef.current = 0;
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

    const fail = () => { if (audioRef.current !== audio) return; stop(); onFail && onFail(); };
    audio.onended = () => { stop(); onDone && onDone(); };
    audio.onerror = fail;
    const p = audio.play();             // called directly inside the tap (needed on iPhone)
    setSpeaking(true);
    tick();
    if (p && p.catch) p.catch(fail);
  }

  const openMenu = () => setMenuOpen(true);

  const openPicker = () => { setCat(null); setClosing(false); setPickerOpen(true); };

  // One press = one step:  activate (welcome voice, once per session)  ->  silence (while he speaks)  ->  options (when he is quiet).
  function toggle() {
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
