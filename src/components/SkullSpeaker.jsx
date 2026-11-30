import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLang } from '../i18n/LangContext.jsx';
import brain from '../skull/brain.json';
import { answerOf, byId, compile, logMiss, pageInfo, prompts } from '../skull/engine.js';
import Skull3D from './Skull3D.jsx';
import { WELCOME } from '../skull/welcome.js';

/*
  Talking 3D skull.
  - EVERYTHING comes from recorded clips in /voice/clips/<id>.<lang>.mp3 (listed in manifest.json). No browser voice, no fallback text.
  - Welcome = the clip "welcome". Plays ONCE per browser session on the first tap, then the comm buttons appear.
  - A button exists only if its clip exists. While a clip plays its transcript is shown; when it ends the text is cleared.
  - The jaw and eyes follow the real audio loudness.
*/
const SKULL_INPUT = false;   // typed question box. Closed on purpose; set true to bring it back.

let clipsPromise = null;
const loadClips = () => (clipsPromise ||= fetch('/voice/clips/manifest.json')
  .then((r) => r.json())
  .then((m) => (m && Array.isArray(m.en) && Array.isArray(m.ar) ? { ext: {}, ...m } : { en: [], ar: [], ext: {} }))
  .catch(() => ({ en: [], ar: [], ext: {} })));
const clipSrc = (m, id, lang) => `/voice/clips/${id}.${lang}.${(m.ext && m.ext[`${id}.${lang}`]) || 'mp3'}`;
const WELCOMED = 'skullWelcomed';

export default function SkullSpeaker({ floating = false }) {
  const { t, lang, setLang } = useLang();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [speaking, setSpeaking] = useState(false);
  const [open, setOpen] = useState(false);
  const [bubble, setBubble] = useState('');
  const [typed, setTyped] = useState('');
  const [clips, setClips] = useState(null);           // which recorded clips exist (manifest) - the skull only knows what was recorded
  const [armed, setArmed] = useState(false);          // home, first visit of the session: waiting for the first tap
  const pendingRef = useRef(null);
  const clipsRef = useRef({ en: [], ar: [], ext: {} });
  const rafRef = useRef(0), audioRef = useRef(null), ctxRef = useRef(null), pollRef = useRef(0);
  const levelRef = useRef(0), rawRef = useRef(0);

  const setJaw = (v) => { levelRef.current = v; if (!audioRef.current) rawRef.current = v * 0.2; };

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    clearInterval(pollRef.current);
    if (audioRef.current) { audioRef.current.onended = null; audioRef.current.onerror = null; audioRef.current.pause(); audioRef.current = null; }
    rawRef.current = 0; levelRef.current = 0;
    setSpeaking(false);
  }, []);

  useEffect(() => { stop(); setBubble(''); }, [lang, stop]);
  useEffect(() => () => { stop(); if (ctxRef.current) ctxRef.current.close().catch(() => {}); }, [stop]);
  useEffect(() => { loadClips().then((m) => { clipsRef.current = m; setClips(m); }); }, []);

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
    srcNode.connect(analyser); analyser.connect(ctx.destination);
    const buf = new Uint8Array(analyser.fftSize);
    let jaw = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      rawRef.current = rms;
      const target = rms < 0.015 ? 0 : Math.min(1, (rms - 0.015) * 7);
      jaw += (target - jaw) * (target > jaw ? 0.5 : 0.2);
      setJaw(jaw);
      rafRef.current = requestAnimationFrame(tick);
    };
    audio.onended = () => { stop(); onDone && onDone(); };
    audio.onerror = () => { stop(); onFail && onFail(); };
    const p = audio.play();
    setSpeaking(true);
    tick();
    if (p && p.catch) p.catch(() => { stop(); onFail && onFail(); });
  }

  // Only recorded clips are ever spoken. No clip for this category/language -> "No records yet", silently.
  function say(id, text, onDone) {
    stop();
    const m = clipsRef.current;
    const none = () => { setBubble(''); onDone && onDone(); };   // no clip -> stay silent, show nothing
    if (id && m[lang] && m[lang].includes(id)) {
      setBubble(text);
      try { playAudio(clipSrc(m, id, lang), () => { setBubble(''); onDone && onDone(); }, none); return; } catch (e) { stop(); }   // text disappears when the voice ends
    }
    none();
  }

  const showOptions = () => {
    setOpen(true);
    loadClips().then((m) => { clipsRef.current = m; setClips(m); setBubble(''); });   // only the buttons, no leftover text
  };

  // The welcome is the clip "welcome" (clips folder), once per session. Then the buttons appear. No clip -> buttons at once.
  function playIntro() {
    try { sessionStorage.setItem(WELCOMED, '1'); } catch (e) {}
    setArmed(false); stop(); setOpen(true);
    loadClips().then((m) => {
      clipsRef.current = m; setClips(m);
      if (!(m[lang] && m[lang].includes(WELCOME.id))) { showOptions(); return; }
      setBubble(WELCOME.text[lang]);
      try { playAudio(clipSrc(m, WELCOME.id, lang), showOptions, showOptions); } catch (e) { stop(); showOptions(); }
    });
  }

  const describePage = () => { const p = pageInfo(pathname); say(p.id, p[lang] || p.en); };

  function run(action) {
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
      case 'stop': stop(); break;
      case 'options': showOptions(); break;
      case 'confirm':
        if (pendingRef.current) { const a = pendingRef.current; pendingRef.current = null; run(a); }
        break;
      default: break;
    }
  }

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
    if (text && !(it.action && it.action.type === 'lang')) { say(it.id, text); if (it.action) run(it.action); }
    else run(it.action);
  }

  const ask = (sentence) => { const s = sentence.trim(); if (s) handle(eng.match(s), s); };

  // Home: first time this session -> wait for the first tap anywhere (browsers block sound before a tap);
  // already welcomed this session -> options are simply there.
  useEffect(() => {
    if (floating) return undefined;
    let welcomed = false;
    try { welcomed = sessionStorage.getItem(WELCOMED) === '1'; } catch (e) {}
    if (welcomed) { showOptions(); return undefined; }
    setArmed(true);
    const first = (e) => { if (e.target.closest && e.target.closest('a,button,input,select,textarea,.skull3d')) return; playIntro(); };
    window.addEventListener('pointerdown', first, { once: true });
    return () => window.removeEventListener('pointerdown', first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Arriving on a page because the skull took you here
  useEffect(() => {
    let arrive = false, scroll = null;
    try {
      arrive = sessionStorage.getItem('skullArrive') === '1'; scroll = sessionStorage.getItem('skullScroll');
      sessionStorage.removeItem('skullArrive'); sessionStorage.removeItem('skullScroll');
    } catch (e) {}
    if (!scroll && !arrive) return;
    setOpen(true);
    loadClips().then((m) => {
      clipsRef.current = m;
      if (scroll) { setTimeout(() => document.getElementById(scroll)?.scrollIntoView({ behavior: 'smooth' }), 350); const it = byId('how_it_works'); it && say(it.id, answerOf(it, lang)); }
      else describePage();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tapSkull = () => {
    if (speaking) { stop(); setBubble(''); return; }
    if (floating) { if (open) { setOpen(false); return; } showOptions(); return; }
    if (armed) playIntro(); else showOptions();
  };

  const face = <Skull3D levelRef={levelRef} rawRef={rawRef} speaking={speaking} lite={floating} onTap={tapSkull} label={t('home.skull.open')} />;

  const eng = useMemo(() => compile(brain, (it) => !!clips && (clips.en.includes(it.id) || clips.ar.includes(it.id))), [clips]);
  const options = clips ? eng.chips().filter((it) => clips[lang].includes(it.id)) : [];
  const panel = open && (
    <div className="skull-panel" role="region" aria-live="polite">
      {bubble && <p className="skull-bubble">{bubble}</p>}
      {options.length > 0 && (
        <div className="skull-chips">
          {options.map((it) => (
            <button key={it.id} type="button" className="skull-chip" onClick={() => handle(it)}>{it.chip[lang] || it.chip.en}</button>
          ))}
        </div>
      )}
      {SKULL_INPUT && <form className="skull-type" onSubmit={(e) => { e.preventDefault(); ask(typed); setTyped(''); }}>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('home.skull.type')} aria-label={t('home.skull.type')} />
        <button type="submit" className="btn btn-primary btn-sm">{t('home.skull.send')}</button>
      </form>}
    </div>
  );

  const state = speaking ? ' is-speaking' : '';
  if (floating) {
    return (
      <div className={'skull skull-float' + state + (open ? ' is-open' : '')}>
        {open && (
          <div className="skull-float-card">
            <button type="button" className="skull-close" onClick={() => { stop(); setOpen(false); }} aria-label={t('home.skull.close')}>×</button>
            {panel}
          </div>
        )}
        <div className="skull-fab">{face}</div>
      </div>
    );
  }
  return (
    <div className={'skull skull-hero' + state}>
      <div className="skull-stage">{face}{armed && <p className="skull-hint">{t('home.skull.hint')}</p>}</div>
      {panel}
    </div>
  );
}
