import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import CartDrawer from './CartDrawer.jsx';

/*
  Always open a page at its very top. Phones restore the previous scroll position on reload / back,
  which could leave the home page resting with the skull half under the top bar.
*/
/* Set to true to switch OFF the browser's pull-down-to-refresh on this site (the page then simply can't be pulled at the top).
   Leave false = normal pull-to-refresh. Flip it only if the top bar still gets stuck over the skull after a pull-refresh. */
const DISABLE_PULL_REFRESH = false;

function useStartAtTop() {
  useEffect(() => {
    try { if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'; } catch (e) {}

    // After a pull-to-refresh, iPhone Chrome can leave the page's real scroll offset out of step with what the page reports,
    // so the top bar ends up on the skull and the next pull-to-refresh is refused. For the first seconds after loading
    // (and only until the visitor touches the screen) we keep the page at the very top and re-sync the offset.
    let touched = false;
    const mark = () => { touched = true; };
    const evs = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    evs.forEach(ev => window.addEventListener(ev, mark, { passive: true, once: true }));

    const fix = () => {                                   // page is scrolled down by itself -> back to the top
      if (touched) return;
      if (window.scrollY > 0) window.scrollTo(0, 0);
    };
    const resync = () => {                                // page says "0": nudge 1px and back so the phone's real offset matches
      if (touched || window.scrollY < 0) return;
      window.scrollTo(0, 1);
      requestAnimationFrame(() => { if (!touched) window.scrollTo(0, 0); });
    };

    fix(); resync();
    const onLoad = () => { fix(); resync(); };
    const onShow = () => { fix(); resync(); };
    window.addEventListener('load', onLoad, { once: true });
    window.addEventListener('pageshow', onShow);
    const iv = setInterval(fix, 150);                     // first ~3 s: catch a late scroll restore
    const stop = setTimeout(() => clearInterval(iv), 3000);
    const t2 = setTimeout(resync, 1200);

    // optional: block pull-to-refresh completely
    let sy = 0, offTouch = null;
    if (DISABLE_PULL_REFRESH) {
      const ts = (e) => { sy = e.touches[0].clientY; };
      const tm = (e) => {
        if (window.scrollY > 0 || e.touches[0].clientY - sy <= 0) return;
        if (e.target.closest && e.target.closest('.skull-sheet-body')) return;
        e.preventDefault();
      };
      document.addEventListener('touchstart', ts, { passive: true });
      document.addEventListener('touchmove', tm, { passive: false });
      offTouch = () => { document.removeEventListener('touchstart', ts); document.removeEventListener('touchmove', tm); };
    }

    return () => {
      clearInterval(iv); clearTimeout(stop); clearTimeout(t2);
      window.removeEventListener('load', onLoad); window.removeEventListener('pageshow', onShow);
      evs.forEach(ev => window.removeEventListener(ev, mark));
      if (offTouch) offTouch();
    };
  }, []);
}

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useStartAtTop();
  return (
    <>
      <Navbar />
      <main className="page"><Outlet /></main>
      <CartDrawer />
    </>
  );
}
