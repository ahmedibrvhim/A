import { useEffect, useState } from 'react';
import { collection, getDocs, getAggregateFromServer, count, average, query, where } from 'firebase/firestore';
import { db } from '../firebase.js';
import { useLang } from '../i18n/LangContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import { useBlocked, useOrderStatus } from '../hooks/useAccess.js';
import Stars from '../components/Stars.jsx';
import BlockedOverlay from '../components/BlockedOverlay.jsx';

const PRICE_EGP = 750;
const PRICE_USD = 15;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];

// Same cache key as the course viewer, so both pages share the last known rating
const RATING_CACHE_KEY = 'ratingsSummary_v1';
const readRatingCache = () => {
  try {
    const c = JSON.parse(localStorage.getItem(RATING_CACHE_KEY) || 'null');
    return c && c.count ? { avg: c.total / c.count, count: c.count } : { avg: 0, count: 0 };
  } catch (e) { return { avg: 0, count: 0 }; }
};

function useRating() {
  const [r, setR] = useState(readRatingCache);   // last known value shows instantly, live value replaces it
  useEffect(() => {
    (async () => {
      try {
        // One tiny server-side count + average instead of downloading every rating document
        const q = query(collection(db, 'ratings'), where('stars', '>=', 1), where('stars', '<=', 5));
        const agg = await getAggregateFromServer(q, { n: count(), avg: average('stars') });
        const n = agg.data().n || 0, avg = agg.data().avg || 0;
        setR({ avg: n ? avg : 0, count: n });
        try { localStorage.setItem(RATING_CACHE_KEY, JSON.stringify({ total: Math.round(avg * n), count: n })); } catch (e) {}
      } catch (e) {
        try {
          const snap = await getDocs(collection(db, 'ratings'));
          let total = 0, n = 0;
          snap.forEach((d) => {
            if (d.id === '_aggregate') return;
            const s = Number(d.data().stars || 0);
            if (s >= 1 && s <= 5) { total += s; n++; }
          });
          setR({ avg: n ? total / n : 0, count: n });
          try { localStorage.setItem(RATING_CACHE_KEY, JSON.stringify({ total, count: n })); } catch (e2) {}
        } catch (e2) { console.warn('Could not load rating:', e2); }
      }
    })();
  }, []);
  return r;
}

// Last known access is remembered so coming back to this page shows the right buttons instantly.
// It is only a display hint: the live check below corrects it within a moment, and the course viewer has its own gate.
const ACCESS_KEY = 'courseAccessHint';
const readHint = () => { try { return JSON.parse(localStorage.getItem(ACCESS_KEY) || 'null'); } catch (e) { return null; } };
const writeHint = (v) => { try { v ? localStorage.setItem(ACCESS_KEY, JSON.stringify(v)) : localStorage.removeItem(ACCESS_KEY); } catch (e) {} };

export default function Courses() {
  const { t, lang } = useLang();
  const { user, ready } = useAuth();
  const { add } = useCart();
  const rating = useRating();
  const order = useOrderStatus(user);
  const block = useBlocked(user);
  const [hint] = useState(readHint);

  // Live answer is in once auth is ready and (signed out, or both Firestore checks have replied)
  const live = ready && (!user || (order.loaded && block.loaded));
  useEffect(() => {
    if (!ready) return;
    if (!user) { writeHint(null); return; }
    if (live) writeHint({ uid: user.uid, status: order.status, blocked: block.blocked, reason: block.reason });
  }, [ready, user, live, order.status, block.blocked, block.reason]);

  // While the live answer is on its way, use the remembered one (if it belongs to this user) instead of flashing wrong buttons
  const usable = !live && hint && (!user || hint.uid === user.uid) ? hint : null;
  const checking = !live && !usable;
  const status  = live ? order.status  : usable ? usable.status  : 'none';
  const blocked = live ? block.blocked : usable ? usable.blocked : false;
  const reason  = live ? block.reason  : usable ? usable.reason  : '';

  const confirmed = status === 'confirmed' && !blocked;
  const pending = status === 'pending';

  const addToCart = () =>
    add({ name: 'How To Rebirth', price: PRICE_EGP, type: 'Digital Book', cover: '/BookCover.jpg' });

  const action = (extra = '') => {
    if (checking) return <button className={`btn btn-muted wide ${extra}`} disabled aria-busy="true">…</button>;
    if (blocked) return <button className={`btn btn-blocked wide ${extra}`} disabled>{t('courses.blocked')}</button>;
    if (confirmed) return <a className={`btn btn-success wide ${extra}`} href="/course-viewer.html">{t('courses.open')}</a>;
    if (pending) return <button className={`btn btn-muted wide ${extra}`} disabled>{t('courses.pending')}</button>;
    return <button className={`btn btn-primary wide ${extra}`} onClick={addToCart}>{t('courses.add')}</button>;
  };

  const num = (n) => n.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US');
  const ratingLabel = rating.count === 0
    ? t('courses.noRatings')
    : rating.count === 1 ? t('courses.rating1') : t('courses.ratings', { n: num(rating.count) });

  return (
    <>
      <section className="page-head">
        <div className="container">
          <h1>{t('courses.title')}</h1>
          <p className="muted">{t('courses.sub')}</p>
        </div>
      </section>

      <section className="section tight">
        <div className="container">
          <article className="course">
            <div className="course-cover"><img src="/BookCover.jpg" alt={t('courses.name')} /></div>
            <div className="course-body">
              <div className="tags">
                <span className="tag">{t('courses.tag.book')}</span>
                <span className="tag">{t('courses.tag.pdfvideo')}</span>
                <span className="tag">{t('courses.tag.ar')}</span>
                <span className="tag">{t('courses.tag.en')}</span>
              </div>
              <h2>{t('courses.name')}</h2>
              <div className="rating-row">
                <Stars value={rating.avg} />
                <strong>{rating.count ? rating.avg.toFixed(1) : '—'}</strong>
                <span className="muted small">{ratingLabel}</span>
              </div>
              <p className="muted">{t('courses.desc')}</p>
              <div className="price-row">
                <span className="price">{num(PRICE_EGP)} <small>{t('courses.egp')}</small></span>
                <span className="price-sep" />
                <span className="price-usd">${num(PRICE_USD)} <small>{t('courses.usd')}</small></span>
              </div>
              {action('course-btn')}
            </div>
          </article>
        </div>
      </section>

      <section className="section section-alt">
        <div className="container">
          <div className="section-head center">
            <h2>{t('courses.inside')}</h2>
            <p className="muted">{t('courses.insideSub')}</p>
          </div>

          <div className="grid-3 chapters">
            {ROMAN.map((r, i) => {
              const body = (
                <>
                  <div className="chapter-top">
                    <span className="chapter-num">{r}</span>
                    <span className={`pill ${confirmed ? 'pill-ok' : ''}`}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {confirmed
                          ? <path d="M5 12.5l4.5 4.5L19 7.5" />
                          : <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>}
                      </svg>
                      {confirmed ? t('courses.unlocked') : t('courses.locked')}
                    </span>
                  </div>
                  <h3>{t(`ch.${i + 1}.n`)}</h3>
                  <p className="muted small">{t(`ch.${i + 1}.d`)}</p>
                </>
              );
              // Unlocked card = link straight to that chapter in the course viewer (the viewer still runs its own access gate first).
              return confirmed
                ? <a className="card chapter open chapter-link" key={r} href={`/course-viewer.html?chapter=${i + 1}`}>{body}</a>
                : <div className="card chapter locked" key={r}>{body}</div>;
            })}
          </div>

          <div className="cta-band">
            <div>
              <span className="muted">{t('courses.unlockAll')}</span>{' '}
              <strong>{num(PRICE_EGP)} {t('courses.egp')}</strong>{' '}
              <span className="muted">/ ${num(PRICE_USD)} {t('courses.usd')}</span>
            </div>
            <div className="cta-action">{action()}</div>
          </div>
        </div>
      </section>

      {blocked && <BlockedOverlay reason={reason} />}
    </>
  );
}
