import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useLang } from '../i18n/LangContext.jsx';
import { useToast } from '../components/Toast.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import { allSpeeches, groupInfo, loadManifest, shownToUsers } from '../skull/engine.js';
import { useSkullVisibility } from '../hooks/useSkullVisibility.js';
import SkullSpeaker from '../components/SkullSpeaker.jsx';
import FireBackdrop from '../components/FireBackdrop.jsx';
import SpeechText from '../components/SpeechText.jsx';
import './skull-speeches.css';

/* Admin only: every skull speech on one page, with the skull on a burning stage. */
export default function SkullSpeeches() {
  const { user, ready } = useAuth();
  // wait for the real sign-in state before deciding, so a refresh never throws the admin out
  if (!ready) return <div className="page-loading" aria-busy="true"><span className="sp-spin" /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (!ADMIN_EMAILS.includes((user.email || '').toLowerCase())) return <Navigate to="/" replace />;
  return <Speeches />;
}

function Speeches() {
  const { t, lang } = useLang();
  const toast = useToast();
  const { show, loaded, setShown } = useSkullVisibility();
  const [manifest, setManifest] = useState(null);
  const [playing, setPlaying] = useState(null);          // id being spoken
  const [selected, setSelected] = useState('welcome');   // text shown under the skull
  const [group, setGroup] = useState(null);              // null = all
  const skull = useRef(null);
  const stage = useRef(null);

  useEffect(() => {
    let on = true;
    loadManifest().then((m) => { if (on) setManifest(m); });
    return () => { on = false; };
  }, []);
  useEffect(() => { setPlaying(null); }, [lang]);        // the skull silences itself on a language switch

  const { welcome, list } = useMemo(() => allSpeeches(manifest, lang), [manifest, lang]);
  const items = [{ ...welcome, chip: t('speeches.welcome'), group: null }, ...list];
  const current = items.find((i) => i.id === selected) || items[0];
  const groups = [...new Set(list.map((i) => i.group))].sort((a, b) => groupInfo(a, lang).order - groupInfo(b, lang).order);
  const visible = group ? list.filter((i) => i.group === group) : items;
  const recorded = items.filter((i) => i.url).length;

  const onPlayingChange = (id, failed) => {
    setPlaying(id);
    if (failed) toast(t('speeches.failed'), 'error');
  };
  const getAudio = () => skull.current && skull.current.audio && skull.current.audio();
  const toggle = (it) => {
    setSelected(it.id);
    if (playing === it.id) { skull.current.stop(); return; }
    setPlaying(it.id);
    skull.current.play(it);                              // inside the tap (needed on iPhone)
    stage.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  return (
    <div className="sp">
      <section className={'sp-stage' + (playing ? ' talking' : '')} ref={stage}>
        <FireBackdrop levelFrom={stage} />
        <div className="sp-stage-in">
          <SkullSpeaker ref={skull} stageOnly fireRing onPlayingChange={onPlayingChange} />
          <SpeechText label={current.chip} text={current.answer} playing={playing === current.id} getAudio={getAudio} />
        </div>
      </section>

      <div className="container sp-body">
        <div className="sp-tabs">
          {[null, ...groups].map((g) => (
            <button key={g || 'all'} type="button" className={group === g ? 'on' : ''} aria-pressed={group === g} onClick={() => setGroup(g)}>
              {g ? groupInfo(g, lang).label : t('speeches.all')}
            </button>
          ))}
        </div>
        {manifest && <p className="sp-count">{t('speeches.count', { r: recorded, n: items.length })}</p>}

        <ul className="sp-list">
          {visible.map((it) => {
            const isIntro = it.id === 'welcome';
            const shown = isIntro || shownToUsers(it, show);
            return (
              <li key={it.id} className={'sp-card' + (selected === it.id ? ' sel' : '') + (playing === it.id ? ' live' : '')}>
                <button type="button" className="sp-text" onClick={() => setSelected(it.id)}>
                  <span className="sp-name">{it.chip}</span>
                  <span className="sp-answer">{it.answer}</span>
                </button>
                <div className="sp-actions">
                  {it.url ? (
                    <button type="button" className="sp-btn play" onClick={() => toggle(it)}>
                      {playing === it.id ? '■ ' + t('speeches.stop') : '▶ ' + t('speeches.play')}
                    </button>
                  ) : manifest && <span className="sp-norec">{t('speeches.norec')}</span>}
                  {!isIntro && (
                    <button type="button" className={'sp-btn' + (shown ? '' : ' off')} disabled={!loaded} aria-pressed={shown}
                      onClick={() => setShown(it.id, !shown).catch(() => toast(t('speeches.saveerr'), 'error'))}>
                      {loaded ? t(shown ? 'speeches.visible' : 'speeches.hidden') : '…'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
