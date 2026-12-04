import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useLang } from '../i18n/LangContext.jsx';
import { useToast } from '../components/Toast.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import { allSpeeches, loadManifest } from '../skull/engine.js';
import SkullSpeaker from '../components/SkullSpeaker.jsx';
import FireBackdrop from '../components/FireBackdrop.jsx';
import SpeechText, { prefetchScans } from '../components/SpeechText.jsx';
import './skull-speeches.css';

/* Admin only: the skull on a full-screen burning stage. Press the skull -> the same options sheet as the home page. */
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
  const [manifest, setManifest] = useState(null);
  const [playing, setPlaying] = useState(null);          // id being spoken
  const skull = useRef(null);
  const stage = useRef(null);

  useEffect(() => {
    let on = true;
    loadManifest().then((m) => { if (on) setManifest(m); });
    return () => { on = false; };
  }, []);
  useEffect(() => { setPlaying(null); }, [lang]);        // the skull silences itself on a language switch

  const texts = useMemo(() => {                          // id -> what he says (for the captions)
    const { welcome, list } = allSpeeches(manifest, lang);
    return new Map([[welcome.id, welcome.answer], ...list.map((i) => [i.id, i.answer])]);
  }, [manifest, lang]);

  useEffect(() => {                                      // scan every clip in the background so the captions are in sync from the first word
    if (!manifest) return undefined;
    const { welcome, list } = allSpeeches(manifest, lang);
    return prefetchScans([welcome.url, ...list.map((i) => i.url)]);
  }, [manifest, lang]);

  const onPlayingChange = (id, failed) => {
    setPlaying(id);
    if (failed) toast(t('speeches.failed'), 'error');
  };
  // the page itself never scrolls (nothing can slide under the top bar while he talks)
  useEffect(() => {
    const h = document.documentElement, b = document.body, ph = h.style.overflow, pb = b.style.overflow;
    h.style.overflow = 'hidden'; b.style.overflow = 'hidden';
    return () => { h.style.overflow = ph; b.style.overflow = pb; };
  }, []);
  const getAudio = () => skull.current && skull.current.audio && skull.current.audio();

  return (
    <div className="sp">
      <section className={'sp-stage' + (playing ? ' talking' : '')} ref={stage}>
        <FireBackdrop levelFrom={stage} />
        <div className="sp-stage-in">
          <SkullSpeaker ref={skull} stageOnly onPlayingChange={onPlayingChange} />
          <div className="sp-slot">
            {!playing && <p className="sp-hint">{t('speeches.hint')}</p>}
            <SpeechText text={playing ? texts.get(playing) : ''} playing={!!playing} getAudio={getAudio} />
          </div>
        </div>
      </section>
    </div>
  );
}
