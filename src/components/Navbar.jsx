import { useEffect, useState } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import Logo from './Logo.jsx';
import LangToggle from './LangToggle.jsx';
import { useLang } from '../i18n/LangContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import { ADMIN_EMAILS } from '../firebase.js';

function Avatar({ user }) {
  const [broken, setBroken] = useState(false);
  const src = user.photoURL && user.photoURL.startsWith('http') && !broken ? user.photoURL : '/Skull.png';
  return <img className="avatar" src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}

export default function Navbar() {
  const { t } = useLang();
  const { user: liveUser, ready, signOut } = useAuth();
  const { count, setOpen } = useCart();
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();

  // Remember who was signed in, so the right button shows straight away on the next load (no "Login" flash).
  // It is only a display hint: as soon as the real sign-in state is known it takes over.
  const [hint] = useState(() => {
    try { return JSON.parse(localStorage.getItem('navUserHint') || 'null'); } catch (e) { return null; }
  });
  useEffect(() => {
    if (!ready) return;
    try {
      if (liveUser) localStorage.setItem('navUserHint', JSON.stringify({
        displayName: liveUser.displayName || '', email: liveUser.email || '', photoURL: liveUser.photoURL || '',
      }));
      else localStorage.removeItem('navUserHint');
    } catch (e) {}
  }, [ready, liveUser]);
  const user = liveUser || (!ready && hint ? hint : null);

  // Close the phone menu on every navigation, when the screen gets wide/rotates, and on Escape
  useEffect(() => setMenu(false), [loc.pathname, loc.key]);
  useEffect(() => {
    const close = () => setMenu(false);
    const onResize = () => { if (window.innerWidth > 860) setMenu(false); };
    const onKey = (e) => { if (e.key === 'Escape') setMenu(false); };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', close);
    window.addEventListener('pageshow', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', close);
      window.removeEventListener('pageshow', close);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  // Freeze the page behind the open menu. Safe now because the bar is position:fixed on phones (the old bug came from a sticky bar).
  // Touches inside the menu still scroll it; touches anywhere else are swallowed so the page underneath never moves.
  useEffect(() => {
    const root = document.documentElement, body = document.body;
    root.classList.toggle('menu-open', menu);
    root.style.overflow = menu ? 'hidden' : '';
    body.style.overflow = menu ? 'hidden' : '';
    if (!menu) return undefined;
    const block = (e) => {
      const m = e.target.closest && e.target.closest('.mobile-menu');
      if (!m || m.scrollHeight <= m.clientHeight) e.preventDefault();
    };
    document.addEventListener('touchmove', block, { passive: false });
    return () => {
      document.removeEventListener('touchmove', block);
      root.classList.remove('menu-open');
      root.style.overflow = '';
      body.style.overflow = '';
    };
  }, [menu]);

  const name = user ? (user.displayName || (user.email || '').split('@')[0]) : '';
  // same instant hint as the user pill, so admin links don't pop in late (display only: each admin page checks the real sign-in)
  const isAdmin = !!user && ADMIN_EMAILS.includes((user.email || '').toLowerCase());
  const logout = async () => { await signOut(); nav('/login'); };

  const links = (
    <>
      <NavLink to="/" end>{t('nav.home')}</NavLink>
      <NavLink to="/courses">{t('nav.courses')}</NavLink>
      <NavLink to="/symmetry">{t('nav.symmetry')}</NavLink>
      <NavLink to="/checkout">{t('nav.checkout')}</NavLink>
      {isAdmin && <NavLink to="/skull-speeches">{t('nav.speeches')}</NavLink>}
      {isAdmin && <NavLink to="/admin">{t('nav.admin')}</NavLink>}
      {isAdmin && <NavLink to="/voice-studio">{t('nav.voice')}</NavLink>}
    </>
  );

  const cartBtn = (
    <button className="btn btn-ghost cart-btn" onClick={() => { setOpen(true); setMenu(false); }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 7h12l-1.2 11H7.2L6 7z" /><path d="M9 7a3 3 0 0 1 6 0" />
      </svg>
      <span>{t('nav.cart')}</span>
      {count > 0 && <span className="badge">{count}</span>}
    </button>
  );

  return (
    <>
    <header className={`nav ${isAdmin ? 'is-admin' : ''}`}>
      <div className="container nav-inner">
        <Logo />
        <nav className="nav-links" aria-label="Primary">{links}</nav>

        <div className="nav-actions">
          <LangToggle />
          {cartBtn}
          {user ? (
            <div className="user-pill">
              <Avatar user={user} />
              <span className="user-name">{name}</span>
              <button className="link-btn" onClick={logout}>{t('nav.signout')}</button>
            </div>
          ) : (
            <Link to="/login" className="btn btn-primary btn-sm">{t('nav.login')}</Link>
          )}
        </div>

        <button
          className={`burger ${menu ? 'open' : ''}`}
          onClick={() => setMenu((m) => !m)}
          aria-label={t('nav.menu')}
          aria-expanded={menu}
        >
          <span /><span /><span />
        </button>
      </div>
    </header>

      <div className={`mobile-menu ${menu ? 'open' : ''}`}>
        <nav className="mobile-links">{links}</nav>
        <div className="mobile-sep" />
        <div className="mobile-row">
          <LangToggle className="wide" />
        </div>
        <div className="mobile-row">{cartBtn}</div>
        <div className="mobile-row">
          {user ? (
            <div className="user-pill wide">
              <Avatar user={user} />
              <span className="user-name">{name}</span>
              <button className="link-btn" onClick={logout}>{t('nav.signout')}</button>
            </div>
          ) : (
            <Link to="/login" className="btn btn-primary wide">{t('nav.login')}</Link>
          )}
        </div>
      </div>
    </>
  );
}
