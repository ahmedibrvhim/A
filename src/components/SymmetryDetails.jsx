import { useState } from 'react';
import { useLang } from '../i18n/LangContext.jsx';
import QualityCard from './QualityCard.jsx';
import SymmetryEditor from './SymmetryEditor.jsx';
import SymmetryResults from './SymmetryResults.jsx';

// Collapsed by default. No scoring here: `current` is whatever scoreFace() last returned (scanner first, then the editor).
export default function SymmetryDetails({ analysis, session, current, snap, onSnap, regionLabel, numFmt }) {
  const { t } = useLang();
  const [opened, setOpened] = useState(false);          // mount on first open (the editor needs a visible size), then keep its history
  return (
    <>
      <details className="sym-adv">
        <summary>{t('sym.adv.quality')}</summary>
        <QualityCard quality={current.quality || session.quality} scores={current.regions} numFmt={numFmt} regionLabel={regionLabel} />
      </details>
      <details className="sym-adv" onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
        <summary>{t('sym.adv.editor')}</summary>
        {opened && (
          <>
            <SymmetryEditor analysis={analysis} session={session} onChange={onSnap} />
            <SymmetryResults analysis={analysis} session={session} snap={snap} regionLabel={regionLabel} />
          </>
        )}
      </details>
    </>
  );
}
