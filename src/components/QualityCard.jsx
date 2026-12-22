import { useLang } from '../i18n/LangContext.jsx';

/*
  Photo quality gate, shown SEPARATELY from the symmetry score: the score says how symmetric the photo is, this says how far to trust it.
  Good / Moderate / Poor from roll cross-check, head turn + nod, cheek-nose ratio, mask + landmark agreement, resolution, lighting and
  transform sync. Directional retake tips appear for every factor that is not good (and the card opens itself when the tier is Poor).
*/
export default function QualityCard({ quality, numFmt, scores = {}, regionLabel = (r) => r }) {
  const { t } = useLang();
  const val = (f) => {
    const v = f.value;
    if (v == null) return '—';
    if (f.id === 'turn' || f.id === 'nod' || f.id === 'roll') return numFmt(v, 1) + '°';
    if (f.id === 'mask' || f.id === 'landmarks') return numFmt(v * 100, 0) + '%';
    if (f.id === 'res') return numFmt(v, 0) + ' px';
    if (f.id === 'light' || f.id === 'drift' || f.id === 'axis') return numFmt(v * 100, 1) + '%';
    return numFmt(v, 0);
  };
  const tips = quality.tips;
  return (
    <section className={'card sym-quality q-' + quality.tier} aria-label={t('sym.q.title')}>
      <div className="sym-q-head">
        <div><span className="sym-label">{t('sym.q.title')}</span><b className="sym-q-badge">{t('sym.rel.' + quality.tier)}</b></div>
        <span className="muted small">{t(quality.manual ? 'sym.q.manual' : 'sym.q.note')}</span>
      </div>
      {tips.length > 0 && (
        <ul className="sym-q-tips" role={quality.tier === 'poor' ? 'alert' : 'status'}>
          <li className="head">{quality.tier === 'poor' ? t('sym.q.retake') : t('sym.q.improve')}</li>
          {tips.map((x) => <li key={x.key} className={x.level}>{t(x.key, x.params)}</li>)}
        </ul>
      )}
      <details open={quality.tier !== 'good'}>
        <summary>{t('sym.q.details')}</summary>
        <ul className="sym-q-factors">
          {quality.factors.map((f) => (
            <li key={f.id}><span className={'dot ' + f.tier} aria-hidden="true" /><span>{t('sym.qf.' + f.id)}</span><b dir="ltr">{val(f)}</b><em>{t('sym.rel.' + f.tier)}</em></li>
          ))}
        </ul>
        {quality.regions && (
          <ul className="sym-regions">
            {quality.regions.map((r) => (
              <li key={r.id} data-region={r.id}>
                <div><span className={'dot ' + r.tier} aria-hidden="true" /><b>{regionLabel(r.id)}</b>
                  <span className="score" dir="auto">{scores[r.id] == null ? t('sym.rel.none') : numFmt(scores[r.id], 1) + '%'}</span></div>
                <small>{t('sym.rel.label')}: {t('sym.rel.' + r.tier)} · {t('sym.qf.axis')}: {r.uncertainty == null ? '—' : numFmt(r.uncertainty * 100, 1) + '%'}
                  {r.deviation == null ? '' : ' · ' + t('sym.rel.gap') + ': ' + numFmt(r.deviation * 100, 1) + '%'}</small>
                {r.reasons.length > 0 && <small>{t('sym.rel.why')}: {r.reasons.map((x) => t('sym.qf.' + x)).join(', ')}</small>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
