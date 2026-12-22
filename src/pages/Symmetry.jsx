import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLang } from '../i18n/LangContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import SkullOracle from '../components/SkullOracle.jsx';
import ScanFrame, { ORDER, TL } from '../components/ScanFrame.jsx';
import { analyzeFile, loadModels, subscribeModelProgress } from '../symmetry/pipeline.js';
import { createSession } from '../symmetry/session.js';
import { scoreFace } from '../symmetry/score.js';
import SymmetryDetails from '../components/SymmetryDetails.jsx';
import { tierOf } from '../symmetry/math.js';
import './symmetry.css';

/*
  /symmetry  -  face symmetry scanner, 100% in the browser.
  guide (how to take the photo, "Next") -> upload -> the skull scans the photo inside a circular frame that zooms onto the face
  (a visible timeline: landmarks, levelling, face outline, midline) -> final score in the skull's cloud + one symmetry score per facial feature + views.
*/
const MOOD_BY_TIER = ['surprised', 'calm', 'calm', 'stern', 'menace'];
const STEPS = ['models', 'landmarks', 'human', 'straighten', 'segment', 'midline'];
const SHOW_MS = 5200;                                      // length of the visible scan timeline (starts when the face is found)
const stageAt = (tl) => (tl < 0 ? 0 : tl < TL.human ? 1 : tl < TL.level ? 2 : tl < TL.mask ? 3 : tl < TL.mid ? 4 : 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const colorOf = (v) => (v == null ? '#777' : v >= 85 ? '#2ecc71' : v >= 70 ? '#f0b429' : '#dc143c');
const band = (v) => (v >= 90 ? 0 : v >= 80 ? 1 : v >= 70 ? 2 : v >= 60 ? 3 : 4);

function SymmetryTool() {
  const { t, lang } = useLang();
  const [phase, setPhase] = useState('guide');            // guide | idle | busy | error | ready
  const [scan, setScan] = useState({ face: null, level: null, mask: null, plan: null });   // what the pipeline found, animated by the scanner
  const [tl, setTl] = useState(-1);                       // scan timeline 0..1 (-1 = face not found yet)
  const [match, setMatch] = useState(null);               // mask outline match % (mask view)
  const [zoomGuide, setZoomGuide] = useState(false);
  const [stage, setStage] = useState(null);
  const [pct, setPct] = useState(0);
  const [mdl, setMdl] = useState({ phase: 'idle', fraction: 0 });   // real download / start-up progress of the scanner models
  const [errCode, setErrCode] = useState(null);
  const [snap, setSnap] = useState(null);                 // latest editor output (null until the editor is opened)
  const [src, setSrc] = useState(null);
  const [data, setData] = useState(null);                 // { analysis, session, res }
  const [say, setSay] = useState({ key: 0, title: '', body: '', mood: 'calm' });
  const [drag, setDrag] = useState(false);
  const [view, setView] = useState('points');             // points | mask | left | right | flip
  const run = useRef(0);

  const speak = useCallback((title, body, mood = 'calm') => setSay((s) => ({ key: s.key + 1, title, body, mood })), []);
  const num = useCallback((v, d = 1) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: d, minimumFractionDigits: d })), [lang]);
  const regionLabel = useCallback((r) => t('sym.region.' + r), [t]);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  // download + warm up the vision models while the person reads the guide, so the scan starts the moment the photo is chosen
  useEffect(() => {
    const id = setTimeout(() => { loadModels().catch(() => {}); }, 250);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => subscribeModelProgress(setMdl), []);

  // when a scan starts, bring the skull, his words and the scanner into view together
  const mainRef = useRef(null);
  useEffect(() => {
    if (phase !== 'busy') return;
    const id = requestAnimationFrame(() => { try { mainRef.current && mainRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* ignore */ } });
    return () => cancelAnimationFrame(id);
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
    else if (phase === 'ready' && data) { const v = verdict(data.res, data.session.quality); speak(v.title, v.body, MOOD_BY_TIER[v.tier]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lang, data]);

  // the scan is a timeline that starts when the face is found (so every step is visible even on a fast device).
  // progress: the real model download while the models load, then tied to the timeline; never reaches 100% before the analysis is done.
  const done = useRef(false);
  const mdlRef = useRef(0);
  mdlRef.current = mdl.fraction;
  const tFace = useRef(null);
  useEffect(() => {
    if (phase !== 'busy') return undefined;
    const t0 = performance.now(); let raf = 0;
    const tick = () => {
      const now = performance.now();
      if (tFace.current == null) { setTl(-1); setPct(18 * mdlRef.current); }
      else {
        const f = Math.min(1, (now - tFace.current) / SHOW_MS);
        setTl(f);
        const base = 18 + 82 * f;
        setPct(done.current ? base : Math.min(92, base));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  async function handleFile(file) {
    if (!file) return;
    const id = ++run.current;
    setErrCode(null); setData(null); setSnap(null); setScan({ face: null, level: null, mask: null, plan: null }); setTl(-1); tFace.current = null; setMatch(null); done.current = false; setPct(0); setView('points');
    setSrc(URL.createObjectURL(file));
    setPhase('busy'); setStage('models');
    const t0 = performance.now();
    try {
      const analysis = await analyzeFile(file, setStage, (e) => {
        if (id !== run.current) return;
        if (e.type === 'face') { if (tFace.current == null) tFace.current = performance.now(); setScan((v) => ({ ...v, face: e })); }
        else if (e.type === 'level') setScan((v) => ({ ...v, level: e }));
        else if (e.type === 'mask') setScan((v) => ({ ...v, mask: e }));
      });
      setStage('midline');
      const session = createSession(analysis);
      const res = scoreFace(analysis, session);
      if (res.total == null) { const e = new Error('no score'); e.code = 'SEGMENT'; throw e; }
      setScan((v) => ({ ...v, plan: { w: analysis.width, h: analysis.height, mid: session.mid, pins: session.pins.filter((p) => p.enabled).map((p) => ({ l: p.l, r: p.r })) } }));
      done.current = true;
      await sleep(Math.max(400, (tFace.current == null ? t0 : tFace.current) + SHOW_MS + 700 - performance.now()));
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
  const again = () => { run.current++; setPhase('idle'); setData(null); setSnap(null); setSrc(null); };
  useEffect(() => {
    if (!zoomGuide) return undefined;
    const k = (e) => { if (e.key === 'Escape') setZoomGuide(false); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [zoomGuide]);

  const res = data && (snap || data.res);
  const q = data && ((snap && snap.quality) || data.session.quality);
  const rows = useMemo(() => (res ? ORDER.filter((r) => res.regions[r] != null).map((r) => ({ r, v: res.regions[r] })) : []), [res]);
  // one current state for everything on screen: the editor's latest output once it is open, else the original scan
  const live = useMemo(() => {
    if (!data) return null;
    const x = snap && snap.state;
    if (!x) return { analysis: data.analysis, session: data.session };
    return { analysis: { ...data.analysis, confidenceFilteredMask: x.mask, validity: x.valid, maskUsable: x.maskUsable }, session: { ...data.session, pins: x.pins, mid: x.mid } };
  }, [data, snap]);
  const edited = !!(snap && data && ((snap.quality && snap.quality.manual) || Math.abs(snap.total - data.res.total) > 1e-6));
  const stageIdx = stageAt(tl);
  const lvl = scan.level && Math.abs(scan.level.angle) >= 0.25 ? Math.abs(scan.level.angle) : 0;

  return (
    <div className={'sym-page' + (phase === 'busy' ? ' is-busy' : '')}>
      <header className="container page-head sym-head">
        <h1>{t('sym.title')}</h1>
        <p className="muted sym-sub">{t('sym.sub')}</p>
      </header>

      <div ref={mainRef} className={"container sym-main" + (phase === "busy" ? " is-busy" : "")}>
        <SkullOracle
          title={say.title} body={say.body} mood={say.mood} speakKey={say.key}
          score={phase === 'ready' && res ? res.total : null} busy={phase === 'busy'} fmt={(v) => num(v, 1)}
        />

        {phase === 'guide' && (
          <section className="sym-guide" aria-labelledby="sym-guide-h">
            <figure className="sym-guide-fig">
              <button type="button" className="sym-guide-zoom" onClick={() => setZoomGuide(true)} aria-label={t('sym.guide.zoom')}>
                <picture>
                  <source srcSet="/symmetry-guide.webp" type="image/webp" />
                  <img src="/symmetry-guide.jpg" alt={t('sym.guide.alt')} width="864" height="1152" decoding="async" />
                </picture>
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
              <b>{STEPS[stageIdx] === 'models' && mdl.phase === 'download' ? t('sym.stage.models.dl') : STEPS[stageIdx] === 'models' && mdl.phase === 'init' ? t('sym.stage.models.init') : t('sym.stage.' + STEPS[stageIdx])}{STEPS[stageIdx] === 'models' && mdl.phase === 'download' && <em className="sym-lvl" dir="ltr">{Math.round(mdl.fraction / 0.9 * 100)}%</em>}{STEPS[stageIdx] === 'straighten' && scan.level && <em className="sym-lvl" dir="ltr">{lvl ? num(lvl, 1) + '°' : '0°'}</em>}</b>
              <div className="sym-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(pct)}><i style={{ width: pct + '%' }} /></div>
              <ol className="sym-dots">{STEPS.map((s, i) => <li key={s} className={i < stageIdx ? 'done' : i === stageIdx ? 'now' : ''} />)}</ol>
            </div>
          </section>
        )}

        {phase === 'ready' && res && (
          <section className="sym-report">
            <p className="sym-human" role="status"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{t('sym.human.ok')}</p>
            {edited && <p className="sym-edited" role="status">{t('sym.edited')}</p>}
            <div className="sym-report-grid">
              <div className="sym-report-photo">
                <ScanFrame mode="done" view={view} onMatch={setMatch} analysis={live.analysis} session={live.session} regions={res.regions} colorOf={colorOf} label={t('sym.scan.alt')} />
                <div className="sym-views" role="group" aria-label={t('sym.view.title')}>
                  {['points', 'mask', 'left', 'right', 'flip'].filter((v) => v !== 'mask' || live.analysis.maskUsable).map((v) => (
                    <button key={v} type="button" className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{t('sym.view.' + v)}</button>
                  ))}
                </div>
                <p className="muted small sym-view-cap" aria-live="polite">{t('sym.view.cap.' + view)}</p>
                {view === 'mask' && (
                  <ul className="sym-legend" aria-label={t('sym.legend.title')}>
                    <li><i className="lg-line" />{t('sym.legend.outline')}</li>
                    <li><i className="lg-dash" />{t('sym.legend.mirror')}</li>
                    <li><i className="lg-hatch" />{t('sym.legend.extra')}</li>
                    {match != null && <li className="lg-match"><b dir="ltr">{num(match, 0)}%</b>{t('sym.legend.match')}</li>}
                  </ul>
                )}
              </div>
              <div className="sym-report-feats card">
                <h2 className="card-title">{t('sym.res.features')}</h2>
                <ul className="sym-feats">
                  {rows.map(({ r, v }, i) => (
                    <li key={r} style={{ '--d': i * 90 + 'ms' }}>
                      <span className="n">{regionLabel(r)}</span>
                      <b dir="ltr" style={{ color: colorOf(v) }}>{num(v, 1)}%</b>
                      <div className="bar"><i style={{ width: v + '%', background: colorOf(v) }} /></div>
                      <em>{t('sym.band.' + band(v))}</em>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {q && (
              <p className={'sym-qline q-' + q.tier} role={q.tier === 'poor' ? 'alert' : 'status'}>
                <span className="dot" aria-hidden="true" />
                <b>{t('sym.q.title')}: {t('sym.rel.' + q.tier)}</b>
                {q.tips[0] && q.tier !== 'good' && <span> — {t(q.tips[0].key, q.tips[0].params)}</span>}
              </p>
            )}
            <SymmetryDetails key={data.analysis.canvas.width + ':' + run.current} analysis={data.analysis} session={data.session} current={res} snap={snap} onSnap={setSnap} regionLabel={regionLabel} numFmt={num} />
            <div className="sym-again"><button type="button" className="btn btn-primary" onClick={again}>{t('sym.again')}</button></div>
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
