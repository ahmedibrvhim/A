import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import SkullOracle from '../components/SkullOracle.jsx';
import SymmetryEditor from '../components/SymmetryEditor.jsx';
import SymmetryResults from '../components/SymmetryResults.jsx';
import { analyzeFile } from '../symmetry/pipeline.js';
import { createSession } from '../symmetry/session.js';
import { REGIONS, tierOf } from '../symmetry/math.js';
import './symmetry.css';

/*
  /symmetry  -  face symmetry from one selfie, 100% in the browser.
  Flow: upload -> analyse (roll fix, landmarks, face mask, midline fit) -> the skull speaks the verdict from a cloud;
  below it the editor (brush / eraser / pins / midline, live score) and the dashboard (annotated + mirrored composites, regions).
*/
const MOOD_BY_TIER = ['surprised', 'calm', 'calm', 'stern', 'menace'];
const STEPS = ['models', 'landmarks', 'straighten', 'segment', 'midline'];
const tick = () => new Promise((r) => setTimeout(r, 30));

export default function Symmetry() {
  const { t, lang } = useLang();
  const [phase, setPhase] = useState('idle');             // idle | busy | error | ready
  const [stage, setStage] = useState(null);
  const [errCode, setErrCode] = useState(null);
  const [data, setData] = useState(null);                 // { analysis, session }
  const [snap, setSnap] = useState(null);
  const [say, setSay] = useState({ key: 0, title: '', body: '', mood: 'calm' });
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const announced = useRef(null);                         // which photo the first verdict was already spoken for
  const lastTier = useRef(-1);
  const settle = useRef(0);

  const speak = useCallback((title, body, mood = 'calm') => setSay((s) => ({ key: s.key + 1, title, body, mood })), []);
  const num = useCallback((v, d = 1) => (v == null ? '—' : v.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: d, minimumFractionDigits: d })), [lang]);
  const regionLabel = useCallback((r) => t('sym.region.' + r), [t]);

  // ── the skull's first words / re-translate when the language changes ──
  useEffect(() => {
    if (phase === 'idle') speak(t('sym.hello.t'), t('sym.hello.b'), 'stern');
    else if (phase === 'busy') speak(t('sym.busy.t'), t('sym.busy.b'), 'stern');
    else if (phase === 'error') speak(t('sym.err.t'), t('sym.err.' + errCode) , 'sad');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lang]);

  // ── verdict text from the live snapshot ──
  const verdict = useCallback((s, pose) => {
    const tier = tierOf(s.total);
    const list = REGIONS.filter((r) => s.regions[r] != null).sort((a, b) => s.regions[b] - s.regions[a]);
    let body = t('sym.v' + tier + '.b');
    if (list.length > 1) body += ' ' + t('sym.say.detail', { best: regionLabel(list[0]), worst: regionLabel(list[list.length - 1]) });
    if (pose && pose.level === 'warn') body += ' ' + t('sym.say.warnpose');
    if (!s.maskUsable) body += ' ' + t('sym.say.nomask');
    return { tier, title: t('sym.v' + tier + '.t'), body };
  }, [t, regionLabel]);

  // first verdict as soon as the editor has produced its first score; later: only when the verdict tier changes and the person pauses
  useEffect(() => {
    if (!snap || !data) return undefined;
    const pose = data.analysis.pose;
    if (announced.current !== data.analysis) {
      announced.current = data.analysis;
      const v = verdict(snap, pose); lastTier.current = v.tier;
      speak(v.title, v.body, MOOD_BY_TIER[v.tier]);
      return undefined;
    }
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const v = verdict(snap, pose);
      if (v.tier !== lastTier.current) { lastTier.current = v.tier; speak(v.title, v.body, MOOD_BY_TIER[v.tier]); }
    }, 1500);
    return () => clearTimeout(settle.current);
  }, [snap, data, verdict, speak]);

  // language switch while a verdict is on screen: say it again in the new language
  const firstLang = useRef(lang);
  useEffect(() => {
    if (firstLang.current === lang) return;
    firstLang.current = lang;
    if (phase === 'ready' && snap && data) { const v = verdict(snap, data.analysis.pose); lastTier.current = v.tier; speak(v.title, v.body, MOOD_BY_TIER[v.tier]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  async function handleFile(file) {
    if (!file) return;
    setErrCode(null); setSnap(null); setData(null); announced.current = null; lastTier.current = -1;
    setPhase('busy'); setStage('models');
    try {
      const analysis = await analyzeFile(file, setStage);
      setStage('midline'); await tick();
      const session = createSession(analysis);
      setData({ analysis, session, id: Date.now() }); setPhase('ready'); setStage(null);
    } catch (e) {
      setErrCode(['IMAGE', 'NO_FACE', 'MODELS', 'SEGMENT'].includes(e && e.code) ? e.code : 'UNKNOWN');
      setPhase('error'); setStage(null);
    }
  }
  const onPick = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; handleFile(f); };
  const onDrop = (e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files && e.dataTransfer.files[0]; handleFile(f); };
  const again = () => { setPhase('idle'); setData(null); setSnap(null); announced.current = null; };

  const a = data && data.analysis;
  const mood = say.mood;

  // pose notices
  const notices = useMemo(() => {
    if (!a) return null;
    const p = a.pose, deg = (v) => num(Math.abs(v), 1) + '°';
    const out = { chips: [], note: null, warn: null };
    if (Math.abs(a.rollApplied) >= 0.5) out.chips.push(t('sym.chip.roll', { d: deg(a.rollApplied) }));
    out.chips.push(t('sym.chip.turn', { d: deg(p.turn) }), t('sym.chip.nod', { d: deg(p.nod) }));
    if (p.level === 'compensate') out.note = t('sym.note.comp', { d: deg(Math.max(Math.abs(p.turn), Math.abs(p.nod))) });
    if (p.level === 'warn') {
      const lines = [];
      const turned = p.cheekRatio > 1.25 || Math.abs(p.turn) > 12;
      const nodded = Math.abs(p.nod) > 12;
      if (turned) lines.push(p.turnDir ? t('sym.warn.turn.' + p.turnDir) : t('sym.warn.turn.any'));
      if (nodded) lines.push(t('sym.warn.nod.' + p.nodDir));
      if (!lines.length) lines.push(t('sym.warn.turn.any'));
      out.warn = lines;
    }
    return out;
  }, [a, t, num]);

  return (
    <div className="sym-page">
      <header className="container page-head sym-head">
        <span className="eyebrow">{t('sym.eyebrow')}</span>
        <h1>{t('sym.title')}</h1>
        <p className="muted sym-sub">{t('sym.sub')}</p>
      </header>

      <div className="container sym-main">
        <SkullOracle
          title={say.title} body={say.body} mood={mood} speakKey={say.key}
          score={phase === 'ready' && snap ? snap.total : null} busy={phase === 'busy'} fmt={(v) => num(v, 1)}
        />

        {(phase === 'idle' || phase === 'error') && (
          <section className="sym-intro">
            <label
              className={'sym-drop' + (drag ? ' over' : '')}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
            >
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={onPick} />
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
              <p className="sym-privacy"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>{t('sym.privacy')}</p>
            </div>
          </section>
        )}

        {phase === 'busy' && (
          <ol className="sym-steps card" aria-live="polite">
            {STEPS.map((s, i) => {
              const cur = STEPS.indexOf(stage), state = i < cur ? 'done' : i === cur ? 'now' : 'wait';
              return <li key={s} className={state}><i>{state === 'done' ? '✓' : state === 'now' ? <span className="spinner" /> : ''}</i>{t('sym.stage.' + s)}</li>;
            })}
          </ol>
        )}

        {phase === 'ready' && a && notices && (
          <>
            <div className="sym-chips">{notices.chips.map((c) => <span key={c} className="pill">{c}</span>)}</div>
            {notices.note && <p className="sym-note" role="status">{notices.note}</p>}
            {notices.warn && (
              <div className={'sym-warn' + (a.pose.severe ? ' severe' : '')} role="alert">
                <b>{t('sym.warn.t')}</b>
                {notices.warn.map((l) => <p key={l}>{l}</p>)}
                <p className="muted small">{t('sym.warn.proceed')}</p>
              </div>
            )}
            {!a.maskUsable && <p className="sym-warn mask" role="alert">{t('sym.nomask.note')}</p>}

            <section className="card sym-card">
              <h2 className="card-title">{t('sym.editor.title')}</h2>
              <SymmetryEditor key={data.id} analysis={a} session={data.session} onChange={setSnap} />
            </section>

            <SymmetryResults analysis={a} session={data.session} snap={snap} regionLabel={regionLabel} />

            <div className="sym-again"><button type="button" className="btn btn-ghost" onClick={again}>{t('sym.again')}</button></div>
          </>
        )}
      </div>
    </div>
  );
}
