import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import StageSkull from '../components/StageSkull.jsx';
import './skull-stage.css';

/*
  /skull-stage  (admin only)  — the hero skull as a 9:16 stage made for screen-recording TikToks.
  Clip = public/voice/tiktok/<name>.mp3 (+ <name>.json with line timings, both made by the TikTok notebook),
  or any audio file picked / dropped on the page. Captions are word-by-word; *starred* words in the json flash crimson.
  Record take: hides every control, waits the chosen delay (nothing on screen), plays, then brings the controls back.
*/
const LS = 'skullStage_v1';
const DEFAULT_SCRIPT = [
  'Welcome, *mortals.*',
  'I came to guide people like you.',
  'I am *Mr. Skull.*',
  'You are *free.*',
  'But I *warn* you.',
  'There is *no going back* from this.',
  'You should *lock in.*',
].join('\n');
const DEFAULTS = {
  clip: 'tiktok-intro', title: 'LOOKSMAXING', mark: 'HOW TO REBIRTH',
  captions: true, embers: true, shake: true, safe: false,
  offset: 0, delay: 2, capScale: 100, script: DEFAULT_SCRIPT,
};
const loadSettings = () => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS) || '{}') }; } catch { return { ...DEFAULTS }; } };

// "I am *Mr. Skull.*" -> [{ txt, hot }]
function parseCaption(s) {
  const out = []; let hot = false, cur = '', curHot = false;
  const push = () => { if (cur) { out.push({ txt: cur, hot: curHot }); cur = ''; curHot = false; } };
  for (const ch of String(s || '')) {
    if (ch === '*') { hot = !hot; continue; }
    if (/\s/.test(ch)) { push(); continue; }
    if (!cur) curHot = hot; else if (hot) curHot = true;
    cur += ch;
  }
  push();
  return out;
}
// give every word its own start/end inside the line (longer words and words before punctuation take longer)
function withWordTimes(start, end, caption) {
  const words = parseCaption(caption);
  const wt = words.map(w => w.txt.replace(/[^\p{L}\p{N}]/gu, '').length + (/[.,!?;:…]$/.test(w.txt) ? 2.5 : 0.5));
  const total = wt.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return words.map((w, i) => {
    const s = start + (end - start) * (acc / total);
    acc += wt[i];
    return { ...w, start: s, end: start + (end - start) * (acc / total) };
  });
}
function buildTimeline(lines) {
  return lines.map(l => ({ start: l.start, end: l.end, words: withWordTimes(l.start, l.end, l.caption || l.text) }));
}
// no json: spread the typed script over the audio length
function fallbackLines(script, duration) {
  const rows = script.split('\n').map(s => s.trim()).filter(Boolean);
  if (!rows.length || !duration) return [];
  const pad0 = 0.18, pad1 = 0.35, usable = Math.max(1, duration - pad0 - pad1);
  const wts = rows.map(r => r.replace(/\*/g, '').length + 9);
  const total = wts.reduce((a, b) => a + b, 0);
  let t = pad0;
  return rows.map((r, i) => {
    const slot = usable * (wts[i] / total);
    const line = { caption: r, text: r.replace(/\*/g, ''), start: t, end: t + slot * 0.8 };
    t += slot;
    return line;
  });
}

function Embers({ on }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !on) return;
    const ctx = c.getContext('2d');
    let w = 0, h = 0, raf = 0, last = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fit = () => { const r = c.parentElement.getBoundingClientRect(); w = r.width; h = r.height; c.width = w * dpr; c.height = h * dpr; };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(c.parentElement);
    const glow = document.createElement('canvas'); glow.width = glow.height = 48;
    const gx = glow.getContext('2d'), gr = gx.createRadialGradient(24, 24, 0, 24, 24, 24);
    gr.addColorStop(0, 'rgba(255,170,150,1)'); gr.addColorStop(0.25, 'rgba(255,45,70,.8)'); gr.addColorStop(1, 'rgba(160,0,20,0)');
    gx.fillStyle = gr; gx.fillRect(0, 0, 48, 48);
    const mk = (initial) => ({
      x: Math.random(), y: initial ? Math.random() : 1.05, r: 0.5 + Math.random() * 1.7,
      v: 0.015 + Math.random() * 0.05, dx: (Math.random() - 0.5) * 0.02, ph: Math.random() * 6.28, a: 0.25 + Math.random() * 0.6,
    });
    const P = Array.from({ length: 64 }, () => mk(true));
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      const dt = Math.min(0.05, (now - (last || now)) / 1000); last = now;
      const lvl = parseFloat(c.parentElement.style.getPropertyValue('--lvl')) || 0;
      const boost = 1 + lvl * 3.2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        p.y -= p.v * dt * boost; p.x += (p.dx + Math.sin(now / 900 + p.ph) * 0.012) * dt;
        if (p.y < -0.05) { P[i] = mk(false); continue; }
        const tw = 0.55 + 0.45 * Math.sin(now / 260 + p.ph);
        ctx.globalAlpha = Math.min(1, p.a * tw * (0.7 + lvl * 0.9)) * Math.min(1, p.y * 4);
        const s = p.r * (w / 360) * 7;
        ctx.drawImage(glow, p.x * w - s / 2, p.y * h - s / 2, s, s);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [on]);
  return on ? <canvas ref={ref} className="ss-embers" aria-hidden="true" /> : null;
}

function Stage() {
  const [cfg, setCfg] = useState(loadSettings);
  const set = (k, v) => setCfg(c => ({ ...c, [k]: v }));
  useEffect(() => { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch { /* not saved */ } }, [cfg]);
  useEffect(() => { document.body.classList.add('ss-open'); return () => document.body.classList.remove('ss-open'); }, []);

  const [clip, setClip] = useState(null);          // { url, duration, lines|null, label }
  const [msg, setMsg] = useState('');
  const [playing, setPlaying] = useState(false);
  const [rec, setRec] = useState('off');           // off | armed | run
  const [panel, setPanel] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 760));
  const [cap, setCap] = useState({ i: -1, w: -1, out: false });
  const [climax, setClimax] = useState(false);
  const [drag, setDrag] = useState(false);

  const skull = useRef(null);
  const frameRef = useRef(null);
  const timers = useRef([]);
  const recRef = useRef('off');
  const capRef = useRef({ i: -1, w: -1, out: false });
  const climaxDone = useRef(false);
  const blobUrl = useRef(null);
  const later = (fn, ms) => { const id = setTimeout(fn, ms); timers.current.push(id); return id; };
  const clearTimers = () => { timers.current.forEach(clearTimeout); timers.current = []; };
  useEffect(() => { recRef.current = rec; }, [rec]);

  // timeline: from the json, or spread from the typed script
  const lines = useMemo(() => {
    if (!clip) return [];
    return clip.lines && clip.lines.length ? clip.lines : fallbackLines(cfg.script, clip.duration);
  }, [clip, cfg.script]);
  const timeline = useMemo(() => buildTimeline(lines), [lines]);
  const tl = useRef(timeline); tl.current = timeline;
  const offs = useRef(cfg.offset); offs.current = cfg.offset;

  const onFrame = useCallback((time) => {
    const t = time - offs.current / 1000, T = tl.current;
    let li = -1;
    for (let i = 0; i < T.length; i++) if (t >= T[i].start - 0.04 && t <= T[i].end + 0.45) li = i;
    let next;
    if (li < 0) next = { i: -1, w: -1, out: false };
    else {
      let wi = 0;
      T[li].words.forEach((w, k) => { if (t >= w.start - 0.02) wi = k; });
      next = { i: li, w: wi, out: t > T[li].end + 0.15 };
    }
    const p = capRef.current;
    if (p.i !== next.i || p.w !== next.w || p.out !== next.out) { capRef.current = next; setCap(next); }
    if (T.length > 2 && li === T.length - 1 && !climaxDone.current && t >= T[li].start) {
      climaxDone.current = true; setClimax(true); later(() => setClimax(false), 1500);
    }
  }, []);

  const zeroLevel = () => { if (frameRef.current) frameRef.current.style.setProperty('--lvl', '0'); };

  const finish = useCallback(() => {
    zeroLevel(); setPlaying(false); capRef.current = { i: -1, w: -1, out: false }; setCap(capRef.current);
    if (recRef.current !== 'off') later(() => setRec('off'), 1800);
  }, []);

  const loadClip = useCallback(async (url, label, lines) => {
    setMsg('Loading…');
    try {
      const duration = await skull.current.load(url);
      setClip({ url, duration, lines: lines || null, label });
      setMsg('');
      return true;
    } catch {
      setClip(null);
      setMsg(`Could not load "${label}". Run the TikTok notebook, put its two files in public/voice/tiktok/, or use "Choose files".`);
      return false;
    }
  }, []);

  const loadByName = useCallback(async (name) => {
    const n = name.trim().replace(/\.(mp3|wav|m4a|json)$/i, '');
    if (!n) return;
    let lines = null;
    try {
      const r = await fetch(`/voice/tiktok/${encodeURIComponent(n)}.json`, { cache: 'no-cache' });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.lines)) lines = j.lines; }
    } catch { /* no timings: typed script is used */ }
    await loadClip(`/voice/tiktok/${encodeURIComponent(n)}.mp3?v=${Date.now()}`, n, lines);
  }, [loadClip]);

  const loadFiles = useCallback(async (fileList) => {
    const files = [...fileList];
    const audio = files.find(f => /^audio\//.test(f.type) || /\.(mp3|wav|m4a|ogg|aac)$/i.test(f.name));
    const json = files.find(f => /\.json$/i.test(f.name));
    if (!audio) { setMsg('Pick an audio file (mp3 / wav / m4a). Add its .json too for exact captions.'); return; }
    let lines = null;
    if (json) { try { const j = JSON.parse(await json.text()); if (Array.isArray(j.lines)) lines = j.lines; } catch { setMsg('That .json could not be read, using the typed script.'); } }
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    blobUrl.current = URL.createObjectURL(audio);
    await loadClip(blobUrl.current, audio.name, lines);
  }, [loadClip]);

  useEffect(() => { loadByName(cfg.clip); /* first load only */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { clearTimers(); if (blobUrl.current) URL.revokeObjectURL(blobUrl.current); }, []);

  const begin = useCallback(async () => {
    if (!clip) { setMsg('Load a clip first.'); return false; }
    climaxDone.current = false; setClimax(false);
    capRef.current = { i: -1, w: -1, out: false }; setCap(capRef.current);
    const ok = await skull.current.start();
    setPlaying(ok);
    if (!ok) setMsg('The browser blocked playback. Tap the skull once, then try again.');
    return ok;
  }, [clip]);

  const stopAll = useCallback(() => {
    clearTimers(); skull.current && skull.current.stop(); zeroLevel();
    setPlaying(false); setRec('off'); setClimax(false);
    capRef.current = { i: -1, w: -1, out: false }; setCap(capRef.current);
  }, []);

  const tap = () => {
    if (rec === 'armed') { clearTimers(); setRec('run'); begin(); return; }
    if (rec === 'run') return;
    if (playing) stopAll(); else begin();
  };

  const recordTake = async () => {
    if (!clip) { setMsg('Load a clip first.'); return; }
    clearTimers();
    setRec('armed'); setPanel(false); setMsg('');
    await skull.current.unlock();
    later(() => { setRec('run'); begin(); }, Math.max(0, cfg.delay) * 1000);
  };

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') stopAll(); else if (e.key === ' ' && e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA' && rec === 'off') { e.preventDefault(); tap(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const fullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  };

  const onDrop = (e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files); };

  const active = cap.i >= 0 && cfg.captions ? timeline[cap.i] : null;
  const recording = rec !== 'off';
  const idleHint = !recording && !playing;

  return (
    <div
      className={'ss' + (recording ? ' is-rec' : '') + (drag ? ' is-drag' : '')}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
    >
      <div className={'ss-frame' + (climax ? ' climax' : '') + (playing ? ' live' : '')} ref={frameRef} style={{ '--lvl': 0 }}>
        <div className="ss-bg" />
        <div className="ss-fog a" /><div className="ss-fog b" />
        <Embers on={cfg.embers} />

        <header className="ss-top">
          {cfg.mark && <div className="ss-mark"><i />{cfg.mark}<i /></div>}
          {cfg.title && <h1 className="ss-title">{cfg.title}</h1>}
        </header>

        <StageSkull
          ref={skull}
          shake={cfg.shake}
          onTap={tap}
          onFrame={(t, d) => { const lv = skull.current ? skull.current.getLevel() : 0; if (frameRef.current) frameRef.current.style.setProperty('--lvl', lv.toFixed(3)); onFrame(t, d); }}
          onEnded={finish}
        />

        <div className="ss-caps" aria-live="off">
          {active && (
            <p key={cap.i} className={'ss-line' + (cap.out ? ' out' : '') + (cap.i === timeline.length - 1 && timeline.length > 2 ? ' last' : '')} style={{ '--cs': cfg.capScale / 100 }}>
              {active.words.map((w, k) => (
                <span key={k} className={'ss-w' + (k < cap.w ? ' past' : '') + (k === cap.w ? ' now' : '') + (k > cap.w ? ' next' : '') + (w.hot ? ' hot' : '')}>{w.txt}</span>
              ))}
            </p>
          )}
        </div>

        {idleHint && <div className="ss-tap">{clip ? 'TAP THE SKULL' : 'LOAD A CLIP'}</div>}

        <div className="ss-flash" />
        <div className="ss-vig" />
        <div className="ss-grain" />
        {cfg.safe && !recording && <div className="ss-safe" aria-hidden="true"><span>top bar</span><span className="r">buttons</span><span className="b">caption / username</span></div>}
      </div>

      {recording && <button type="button" className="ss-exit" onClick={stopAll} aria-label="Exit record mode" />}

      {!recording && (
        <button type="button" className="ss-gear" onClick={() => setPanel(p => !p)} aria-label="Controls" aria-expanded={panel}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
        </button>
      )}

      {!recording && panel && (
        <aside className="ss-panel">
          <div className="ss-ph">
            <strong>Skull Stage</strong>
            <Link to="/" className="ss-link">← Site</Link>
          </div>

          <div className="ss-group">
            <label className="ss-lbl">Clip</label>
            <div className="ss-row">
              <input className="ss-in grow" value={cfg.clip} onChange={e => set('clip', e.target.value)} onKeyDown={e => e.key === 'Enter' && loadByName(cfg.clip)} placeholder="tiktok-intro" spellCheck="false" />
              <button type="button" className="ss-btn" onClick={() => loadByName(cfg.clip)}>Load</button>
            </div>
            <label className="ss-btn file">
              Choose files (mp3 + json)…
              <input type="file" accept="audio/*,.mp3,.wav,.m4a,.json" multiple onChange={e => { if (e.target.files.length) loadFiles(e.target.files); e.target.value = ''; }} />
            </label>
            <p className="ss-note">
              {clip
                ? <>Loaded <b>{clip.label}</b> · {clip.duration.toFixed(1)}s · {clip.lines ? `${clip.lines.length} timed lines` : 'timings estimated from the script below'}</>
                : (msg || 'Reads /voice/tiktok/<name>.mp3 and .json. You can also drop files anywhere on the page.')}
            </p>
            {clip && msg && <p className="ss-note warn">{msg}</p>}
          </div>

          <div className="ss-group">
            <button type="button" className="ss-btn big pri" onClick={recordTake} disabled={!clip}>● Record take</button>
            <div className="ss-row">
              <button type="button" className="ss-btn grow" onClick={tap} disabled={!clip}>{playing ? '■ Stop' : '▶ Preview'}</button>
              <button type="button" className="ss-btn grow" onClick={fullscreen}>Fullscreen</button>
            </div>
            <label className="ss-sl"><span>Start delay <b>{cfg.delay}s</b></span><input type="range" min="0" max="6" step="1" value={cfg.delay} onChange={e => set('delay', +e.target.value)} /></label>
            <p className="ss-note">Record take hides everything and starts silently after the delay. Start your screen recorder first. <b>Esc</b> or a tap in the top-left corner exits.</p>
          </div>

          <div className="ss-group">
            <label className="ss-lbl">Look</label>
            <div className="ss-row">
              <input className="ss-in grow" value={cfg.title} onChange={e => set('title', e.target.value)} placeholder="Hook title" />
            </div>
            <div className="ss-row">
              <input className="ss-in grow" value={cfg.mark} onChange={e => set('mark', e.target.value)} placeholder="Small brand line" />
            </div>
            <div className="ss-checks">
              <label><input type="checkbox" checked={cfg.captions} onChange={e => set('captions', e.target.checked)} /> Captions</label>
              <label><input type="checkbox" checked={cfg.embers} onChange={e => set('embers', e.target.checked)} /> Embers</label>
              <label><input type="checkbox" checked={cfg.shake} onChange={e => set('shake', e.target.checked)} /> Shake</label>
              <label><input type="checkbox" checked={cfg.safe} onChange={e => set('safe', e.target.checked)} /> TikTok safe zone</label>
            </div>
            <label className="ss-sl"><span>Caption size <b>{cfg.capScale}%</b></span><input type="range" min="70" max="130" step="5" value={cfg.capScale} onChange={e => set('capScale', +e.target.value)} /></label>
            <label className="ss-sl"><span>Caption timing <b>{cfg.offset > 0 ? '+' : ''}{cfg.offset} ms</b></span><input type="range" min="-300" max="300" step="10" value={cfg.offset} onChange={e => set('offset', +e.target.value)} /></label>
          </div>

          <details className="ss-group">
            <summary className="ss-lbl">Fallback script (only if no .json)</summary>
            <textarea className="ss-in ta" rows="7" value={cfg.script} onChange={e => set('script', e.target.value)} spellCheck="false" />
            <p className="ss-note">One caption per line. Put *stars* around words that should flash.</p>
          </details>
        </aside>
      )}

      {drag && <div className="ss-drop">Drop the mp3 (and its .json)</div>}
    </div>
  );
}

export default function SkullStage() {
  const { user, ready } = useAuth();
  if (!ready) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!ADMIN_EMAILS.includes((user.email || '').toLowerCase())) return <Navigate to="/" replace />;
  return <Stage />;
}
