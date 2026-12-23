import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLang } from '../i18n/LangContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import SkullOracle from '../components/SkullOracle.jsx';
import ScanFrame, { ORDER, TL } from '../components/ScanFrame.jsx';
import { analyzeFile, loadModels, subscribeModelProgress } from '../symmetry/pipeline.js';
import { createSession } from '../symmetry/session.js';
import { scoreFace } from '../symmetry/score.js';
import { tierOf } from '../symmetry/math.js';
import { FEATURES } from '../symmetry/features.js';
import { featureMismatch } from '../symmetry/mismatch.js';
import './symmetry.css';

const SymmetryEditor = lazy(() => import('../components/SymmetryEditor.jsx'));      // only downloaded when someone opens it

/*
  /symmetry  -  face symmetry scanner, 100% in the browser.
  guide (how to take the photo, "Next") -> upload -> the skull scans the photo inside a circular frame that zooms onto the face
  (a visible timeline: landmarks, levelling, face outline, midline) -> final score in the skull's cloud + one symmetry score per facial feature + views.
*/
const MOOD_BY_TIER = ['surprised', 'calm', 'calm', 'stern', 'menace'];
const SHOW_MS = 7000;                                      // length of the visible scan timeline (starts when the face is found)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const colorOf = (v) => (v == null ? '#777' : v >= 85 ? '#2ecc71' : v >= 70 ? '#f0b429' : '#dc143c');
const band = (v) => (v >= 90 ? 0 : v >= 80 ? 1 : v >= 70 ? 2 : v >= 60 ? 3 : 4);

const Ico = ({ children }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const VIEW_ICON = {
  points: <Ico><path d="M12 3v18" /><circle cx="6" cy="9" r="1.8" /><circle cx="18" cy="9" r="1.8" /><circle cx="7.5" cy="16" r="1.8" /><circle cx="16.5" cy="16" r="1.8" /></Ico>,
  mask: <Ico><path d="M5 9a7 7 0 0 1 14 0v3c0 5-4 9-7 9s-7-4-7-9z" /><path d="M9 11h.01M15 11h.01M10 16h4" /></Ico>,
  left: <Ico><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" /><path d="M12 4a8 8 0 0 1 0 16" /></Ico>,
  right: <Ico><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /><path d="M12 4a8 8 0 0 0 0 16" /></Ico>,
  flip: <Ico><path d="M12 3v18" strokeDasharray="2 3" /><path d="M9 7l-6 10h6zM15 7l6 10h-6z" /></Ico>,
};

const noop = () => {};                                     // corrections stay inside the editor; the verdict above is the automatic reading

function SymmetryTool() {
  const { t, lang } = useLang();
  const [phase, setPhase] = useState('guide');            // guide | idle | busy | error | ready
  const [scan, setScan] = useState({ face: null, level: null, mask: null, plan: null });   // what the pipeline found, animated by the scanner
  const [tl, setTl] = useState(-1);                       // scan timeline 0..1 (-1 = face not found yet)
  const [zoomGuide, setZoomGuide] = useState(false);
  const [stage, setStage] = useState(null);
  const [pct, setPct] = useState(0);
  const [mdl, setMdl] = useState({ phase: 'idle', fraction: 0 });   // real download / start-up progress of the scanner models
  const [errCode, setErrCode] = useState(null);
  const [src, setSrc] = useState(null);
  const [data, setData] = useState(null);                 // { analysis, session, res }
  const [say, setSay] = useState({ key: 0, title: '', body: '', mood: 'calm' });
  const [drag, setDrag] = useState(false);
  const [view, setView] = useState('points');             // points | mask | left | right | flip (inverted) | orig (the same button, pressed again)
  const [revealed, setRevealed] = useState(false);        // results are shown once the skull has finished (or is tapped)
  const run = useRef(0);
  const [inspect, setInspect] = useState(false);          // the mask / pin editor under the report
  const reportRef = useRef(null);
  const heroRef = useRef(null);
  const fitRef = useRef(null);
  const revealTimer = useRef(0);

  const speak = useCallback((title, body, mood = 'calm', verdictSaid = false) => setSay((s) => ({ key: s.key + 1, title, body, mood, verdict: verdictSaid })), []);
  const num = useCallback((v, d = 1) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: d, minimumFractionDigits: d })), [lang]);
  const regionLabel = useCallback((r) => t('sym.region.' + r), [t]);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  // download + warm up the vision models while the person reads the guide, so the scan starts the moment the photo is chosen
  useEffect(() => {
    const id = setTimeout(() => { loadModels().catch(() => {}); }, 250);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => subscribeModelProgress(setMdl), []);

  // every step (guide, upload, scan, result) opens with the skull at the top of the screen, never half-way down the page
  useLayoutEffect(() => {
    try { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); } catch (e) { window.scrollTo(0, 0); }
  }, [phase]);

  const verdict = useCallback((res, quality) => {
    const tier = tierOf(res.total);
    const list = ORDER.filter((r) => res.regions[r] != null).sort((a, b) => res.regions[b] - res.regions[a]);
    let body = t('sym.v' + tier + '.b');
    if (list.length > 1) body += ' ' + t('sym.say.detail', { best: regionLabel(list[0]), worst: regionLabel(list[list.length - 1]) });
    if (quality && quality.tier === 'poor') body += ' ' + t('sym.say.warnpose');
    return { tier, title: t('sym.v' + tier + '.t'), body };
  }, [t, regionLabel]);

  // skull's words follow the phase (and the language)
  useEffect(() => {
    if (phase === 'guide') speak(t('sym.guide.say.t'), t('sym.guide.say.b'), 'calm');
    else if (phase === 'idle') speak(t('sym.hello.t'), t('sym.hello.b'), 'stern');
    else if (phase === 'busy') speak(t('sym.busy.t'), t('sym.busy.b'), 'stern');
    else if (phase === 'error') speak(t('sym.err.t'), t('sym.err.' + errCode), 'sad');
    else if (phase === 'ready' && data) { const v = verdict(data.res, data.session.quality); speak(v.title, v.body, MOOD_BY_TIER[v.tier], true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lang, data]);

  // Progress is one smooth, never-jumping value:
  //   1. while the photo is analysed it creeps from 0 towards 30%
  //   2. when the analysis is finished the visible scan timeline plays and carries it on to 100%
  // The analysis freezes the screen for moments, so each frame may only advance by a small step (never by wall-clock time).
  const done = useRef(false);
  const finish = useRef(null);
  const mdlRef = useRef(mdl);
  mdlRef.current = mdl;
  useEffect(() => {
    if (phase !== 'busy') return undefined;
    let raf = 0, last = performance.now(), p = 0, f = 0, from = 0;
    const tick = (now) => {
      const dt = Math.max(0, Math.min(40, now - last)); last = now;
      if (!done.current) {
        const m = mdlRef.current, cap = m.phase === 'download' ? 30 * m.fraction : 30;
        p += Math.max(0, cap - p) * (dt / 2600);
        from = p; setTl(-1); setPct(p);
      } else {
        f = Math.min(1, f + dt / SHOW_MS);
        setTl(f); setPct(from + (100 - from) * f);
        if (f >= 1) { if (finish.current) finish.current(); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  // ── results: the skull talks first (page locked), then they open by themselves ──
  const talking = phase === 'ready' && !!data && !revealed;
  const reveal = useCallback(() => { clearTimeout(revealTimer.current); setRevealed(true); }, []);
  const onSpoken = () => { if (phase === 'ready' && say.verdict && !revealed) { clearTimeout(revealTimer.current); revealTimer.current = setTimeout(reveal, 200); } };
  useEffect(() => () => clearTimeout(revealTimer.current), [data]);

  // no scrolling while the skull is giving the result
  useEffect(() => {
    if (!talking) return undefined;
    const root = document.documentElement, body = document.body;
    const prev = [root.style.overflow, body.style.overflow];
    root.style.overflow = 'hidden'; body.style.overflow = 'hidden';
    const stopTouch = (e) => { if (e.touches.length < 2 && e.cancelable) e.preventDefault(); };
    const stopWheel = (e) => { if (!e.ctrlKey) e.preventDefault(); };
    const stopKey = (e) => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) e.preventDefault(); };
    document.addEventListener('touchmove', stopTouch, { passive: false });
    document.addEventListener('wheel', stopWheel, { passive: false });
    window.addEventListener('keydown', stopKey);
    return () => {
      root.style.overflow = prev[0]; body.style.overflow = prev[1];
      document.removeEventListener('touchmove', stopTouch); document.removeEventListener('wheel', stopWheel); window.removeEventListener('keydown', stopKey);
    };
  }, [talking]);

  // skull + cloud must fit one screen (nothing can be scrolled to), so shrink them on short screens
  useLayoutEffect(() => {
    const hero = heroRef.current, fit = fitRef.current;
    if (!hero || !fit) return undefined;
    if (phase !== 'ready') { fit.style.transform = ''; return undefined; }
    const size = () => {
      const k = Math.min(1, (hero.clientHeight - 56) / Math.max(1, fit.offsetHeight));
      fit.style.transform = k < 1 ? `scale(${k})` : '';
    };
    size();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null;
    if (ro) { ro.observe(fit); ro.observe(hero); }
    return () => ro && ro.disconnect();
  }, [phase]);

  // glide down to the results as they animate in
  useEffect(() => {
    if (!revealed) return undefined;
    const soft = !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const id = requestAnimationFrame(() => { if (reportRef.current) reportRef.current.scrollIntoView({ behavior: soft ? 'smooth' : 'auto', block: 'start' }); });
    return () => cancelAnimationFrame(id);
  }, [revealed]);

  async function handleFile(file) {
    if (!file) return;
    const id = ++run.current;
    setErrCode(null); setData(null); setInspect(false); setRevealed(false); setScan({ face: null, level: null, mask: null, plan: null }); setTl(-1); done.current = false; finish.current = null; setPct(0); setView('points');
    setSrc(URL.createObjectURL(file));
    setPhase('busy'); setStage('models');
    try {
      const analysis = await analyzeFile(file, setStage, (e) => {
        if (id !== run.current) return;
        if (e.type === 'face') setScan((v) => ({ ...v, face: e }));
        else if (e.type === 'level') setScan((v) => ({ ...v, level: e }));
        else if (e.type === 'mask') setScan((v) => ({ ...v, mask: e }));
      });
      setStage('midline');
      const session = createSession(analysis);
      const res = scoreFace(analysis, session);
      if (res.total == null) { const e = new Error('no score'); e.code = 'SEGMENT'; throw e; }
      setScan((v) => ({ ...v, plan: { w: analysis.width, h: analysis.height, mid: session.mid, pins: session.pins.filter((p) => p.enabled).map((p) => ({ l: p.l, r: p.r })) } }));
      if (id !== run.current) return;
      const played = new Promise((resolve) => { finish.current = resolve; });
      done.current = true;
      await played;                                          // the whole scan has been shown, up to 100%
      await sleep(600);
      if (id !== run.current) return;
      setData({ analysis, session, res }); setPhase('ready'); setStage(null);
    } catch (e) {
      if (id !== run.current) return;
      setErrCode(['IMAGE', 'NO_FACE', 'MULTI', 'NOT_HUMAN', 'SMALL', 'MODELS', 'SEGMENT'].includes(e && e.code) ? e.code : 'UNKNOWN');
      setPhase('error'); setStage(null);
    }
  }
  const onPick = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; handleFile(f); };
  const onDrop = (e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files && e.dataTransfer.files[0]; handleFile(f); };
  const again = () => { run.current++; setPhase('idle'); setData(null); setRevealed(false); setSrc(null); };
  useEffect(() => {
    if (!zoomGuide) return undefined;
    const k = (e) => { if (e.key === 'Escape') setZoomGuide(false); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [zoomGuide]);

  const res = data && data.res;
  const q = data && data.session.quality;
  // the line of text under the scanner: what is being done right now
  const STEPS = ['human', 'straighten', 'landmarks', 'segment', 'midline'];
  // while the photo is still being analysed, the first step (human detection) is the one shown as running
  const stepNo = tl < 0 ? (stage && stage !== 'models' ? 0 : -1) : tl < TL.tilt ? 0 : tl < TL.dots ? 1 : tl < TL.mask ? 2 : tl < TL.mid ? 3 : 4;
  let stepKey = stepNo >= 0 ? STEPS[stepNo] : 'models';
  const tilt = tl >= TL.tilt && scan.level ? Math.abs(scan.level.tilt) : null;
  if (stepKey === 'models' && (mdl.phase === 'download' || mdl.phase === 'init')) stepKey += mdl.phase === 'download' ? '.dl' : '.init';
  // real download progress of the scanner files (the pipeline reports the download as the first 90% of loading)
  const dlPct = stepKey === 'models.dl' ? Math.min(100, Math.round((mdl.fraction / 0.9) * 100)) : null;
  const gaps = useMemo(() => (data ? featureMismatch(data.analysis, data.session.mid) : {}), [data]);
  const rows = useMemo(() => (res ? ORDER.filter((r) => res.regions[r] != null).map((r) => ({ r, v: res.regions[r] })) : []), [res]);

  return (
    <div className={'sym-page' + (phase === 'busy' ? ' is-busy' : '')}>
      {/* the page opens straight on the skull: the title is kept for screen readers and search only */}
      <h1 className="sym-sr">{t('sym.title')}</h1>

      <div className={"container sym-main" + (phase === "busy" ? " is-busy" : "")}>
        {/* while scanning only the photo frame is on screen: no skull, no cloud */}
        {phase !== 'busy' && (
          <div className={'sym-hero' + (phase === 'ready' ? ' is-ready' : '')} ref={heroRef}>
            <div className="sym-hero-fit" ref={fitRef}>
              <SkullOracle
                title={say.title} body={say.body} mood={say.mood} speakKey={say.key}
                score={phase === 'ready' && res ? res.total : null} fmt={(v) => num(v, 1)}
                delay={phase === 'ready' ? 700 : 0} onDone={onSpoken}
                onTap={talking && say.verdict ? reveal : undefined} tapLabel={t('sym.tap')} hint={talking ? t('sym.tap') : null}
              />
            </div>
          </div>
        )}

        {phase === 'guide' && (
          <section className="sym-guide" aria-labelledby="sym-guide-h">
            <figure className="sym-guide-fig">
              <button type="button" className="sym-guide-zoom" onClick={() => setZoomGuide(true)} aria-label={t('sym.guide.zoom')}>
                <img src="/symmetry-guide.jpg" alt={t('sym.guide.alt')} width="864" height="1152" decoding="async" />
                <span className="sym-guide-hint"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3M11 8v6M8 11h6" /></svg>{t('sym.guide.zoom')}</span>
              </button>
            </figure>
            <div className="sym-guide-body card">
              <p className="sym-eyebrow">{t('sym.guide.step')}</p>
              <h2 id="sym-guide-h" className="sym-guide-title">{t('sym.guide.title')}</h2>
              <p className="muted sym-guide-lead">{t('sym.guide.lead')}</p>
              <ol className="sym-guide-list">
                {[1, 2, 3, 4].map((i) => (
                  <li key={i}>
                    <span className="num" aria-hidden="true">{i}</span>
                    <div><b>{t('sym.guide.' + i + '.t')}</b><span>{t('sym.guide.' + i + '.b')}</span></div>
                  </li>
                ))}
              </ol>
              <div className="sym-guide-actions">
                <button type="button" className="btn btn-primary sym-next" onClick={() => setPhase('idle')}>
                  {t('sym.guide.next')}
                  <svg className="arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </button>
                <ol className="sym-steps-dots" aria-hidden="true"><li className="now" /><li /></ol>
              </div>
              <p className="sym-privacy"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>{t('sym.privacy')}</p>
            </div>
          </section>
        )}

        {zoomGuide && (
          <div className="sym-lightbox" role="dialog" aria-modal="true" aria-label={t('sym.guide.alt')} onClick={() => setZoomGuide(false)}>
            <button type="button" className="sym-lightbox-x" aria-label={t('sym.guide.close')} onClick={() => setZoomGuide(false)}>×</button>
            <img src="/symmetry-guide.jpg" alt={t('sym.guide.alt')} onClick={(e) => e.stopPropagation()} />
          </div>
        )}

        {(phase === 'idle' || phase === 'error') && (
          <section className="sym-intro">
            <label
              className={'sym-drop' + (drag ? ' over' : '')}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
            >
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={onPick} />
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11M7.5 8.5L12 4l4.5 4.5" />
              </svg>
              <b>{t('sym.drop')}</b>
              <span className="muted small">{t('sym.drop.sub')}</span>
              <span className="btn btn-primary">{t('sym.drop.btn')}</span>
            </label>
            <div className="sym-tips card">
              <h2 className="card-title">{t('sym.tips.title')}</h2>
              <ul>{[1, 2, 3, 4].map((i) => <li key={i}>{t('sym.tip' + i)}</li>)}</ul>
              <button type="button" className="sym-link" onClick={() => setPhase('guide')}>{t('sym.guide.back')}</button>
              <p className="sym-privacy"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>{t('sym.privacy')}</p>
            </div>
          </section>
        )}

        {phase === 'busy' && (
          <section className="sym-scanner" aria-live="polite">
            <ScanFrame mode="scan" src={src} pct={pct} tl={tl} scan={scan} label={t('sym.scan.alt')} />
            <div className="sym-scan-status">
              <b key={stepKey}>{t('sym.stage.' + stepKey)}{dlPct != null && <span className="sym-dl" dir="ltr"> {dlPct.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US')}%</span>}</b>
              <ol className="sym-scan-list">
                {STEPS.map((k, i) => {
                  const verified = k === 'human' && i < stepNo;
                  return (
                    <li key={k} className={(i < stepNo ? 'done' : i === stepNo ? 'now' : '') + (verified ? ' ok' : '')} aria-current={i === stepNo ? 'step' : undefined}>
                      <i aria-hidden="true">{i < stepNo ? '✓' : num(i + 1, 0)}</i>
                      <span>{t(verified ? 'sym.human.ok' : 'sym.stage.' + k)}</span>
                      {k === 'straighten' && tilt != null && <em className="sym-lvl" dir="ltr">{num(tilt, 1)}°</em>}
                    </li>
                  );
                })}
              </ol>
            </div>
          </section>
        )}

        {phase === 'ready' && res && revealed && (
          <section className="sym-report" ref={reportRef}>
            <div className="sym-report-grid">
              <div className="sym-report-photo">
                <ScanFrame mode="done" view={view} analysis={data.analysis} session={data.session} regions={res.regions} colorOf={colorOf} label={t('sym.scan.alt')} />
                <div className="sym-views" role="group" aria-label={t('sym.view.title')}>
                  {['points', 'mask', 'left', 'right', 'flip'].filter((v) => v !== 'mask' || data.analysis.maskUsable).map((v) => {
                    // the invert button holds two pictures: each press switches between inverted and original
                    const on = view === v || (v === 'flip' && view === 'orig');
                    return (
                      <button key={v} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => setView(v === 'flip' && view === 'flip' ? 'orig' : v)}>
                        {VIEW_ICON[v]}<span>{t('sym.view.' + (v === 'flip' && view === 'orig' ? 'orig' : v))}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="muted small sym-view-cap" aria-live="polite">{t('sym.view.cap.' + view)}</p>
                {view === 'mask' && (
                  <ul className="sym-parts" aria-label={t('sym.legend.title')}>
                    <li><i style={{ background: '#fff' }} />{t('sym.legend.head')}</li>
                    {FEATURES.map((f) => <li key={f.id}><i style={{ background: f.color }} />{regionLabel(f.id)}{gaps[f.id] != null && <span dir="ltr"> {num(gaps[f.id], 0)}%</span>}</li>)}
                    <li>{t('sym.legend.mirror')}</li>
                  </ul>
                )}
              </div>
              <div className="sym-report-feats card">
                <h2 className="sym-feats-h">{t('sym.res.features')}</h2>
                {res.reliabilityTier && <p className={'sym-rel r-' + res.reliabilityTier}>{t('sym.rel.' + res.reliabilityTier)}</p>}
                <ul className="sym-feats">
                  {rows.map(({ r, v }, i) => (
                    <li key={r} style={{ '--d': i * 90 + 'ms' }}>
                      <span className="n">{regionLabel(r)}<em>{t('sym.band.' + band(v))}{res.detail && res.detail[r] && <> · {res.detail[r].basis === 'landmarks' ? t('sym.basis.landmarks') : t('sym.conf', { p: num(100 * res.detail[r].confidence, 0) })}</>}</em></span>
                      <div className="bar"><i style={{ width: v + '%', background: colorOf(v) }} /></div>
                      <b dir="ltr" style={{ color: colorOf(v) }}>{num(v, 1)}%</b>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {q && (
              <p className={'sym-qline q-' + q.tier} role={q.tier === 'poor' ? 'alert' : 'status'}>
                <span className="dot" aria-hidden="true" />
                <b>{t('sym.q.title')}: {t('sym.q.' + q.tier)}</b>
                {q.tips[0] && q.tier !== 'good' && <span> — {t(q.tips[0].key, q.tips[0].params)}</span>}
              </p>
            )}
            <div className="sym-inspect">
              <button type="button" className="btn btn-ghost" aria-expanded={inspect} onClick={() => setInspect((v) => !v)}>{t(inspect ? 'sym.inspect.close' : 'sym.inspect.open')}</button>
              {inspect && (
                <div className="card sym-card">
                  <Suspense fallback={<span className="spinner big" />}><SymmetryEditor analysis={data.analysis} session={data.session} onChange={noop} /></Suspense>
                </div>
              )}
            </div>
            <div className="sym-again">
              <button type="button" className="sym-rescan" onClick={again}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" /></svg>
                {t('sym.again')}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

// Sign-in gate: signed-out visitors are sent to /login and come back here afterwards (same pattern as /checkout).
// The tool itself (and the model preload) only mounts once a user is signed in.
export default function Symmetry() {
  const { user, ready } = useAuth();
  const nav = useNavigate();
  useEffect(() => {
    if (ready && !user) {
      sessionStorage.setItem('redirectAfterLogin', '/symmetry');
      nav('/login', { replace: true });
    }
  }, [ready, user, nav]);
  if (!ready || !user) return <div className="page-loading"><span className="spinner big" /></div>;
  return <SymmetryTool />;
}
