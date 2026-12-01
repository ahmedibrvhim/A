import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import CartDrawer from './CartDrawer.jsx';

/*
  Always open a page at its very top. Phones restore the previous scroll position on reload / back,
  which could leave the home page resting with the skull half under the top bar.
*/
function useStartAtTop() {
  useEffect(() => {
    try { if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'; } catch (e) {}
    // 'instant' on purpose: never a smooth animation that could fight the visitor's finger
    const top = () => window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    top();
    let moved = false;                                   // the moment the visitor touches / scrolls, we never force the top again
    const mark = () => { moved = true; };
    const base = ['wheel', 'touchstart', 'touchmove', 'keydown', 'mousedown'];
    base.forEach(ev => window.addEventListener(ev, mark, { passive: true, once: true }));
    const settle = () => { if (!moved) top(); };         // iPhone browsers may restore the old position right after load
    const onShow = () => settle();
    window.addEventListener('pageshow', onShow);
    window.addEventListener('load', settle, { once: true });
    const r1 = requestAnimationFrame(() => requestAnimationFrame(settle));
    const t1 = setTimeout(() => { settle(); moved = true; }, 600);   // after this the page is never touched again
    return () => {
      window.removeEventListener('pageshow', onShow); window.removeEventListener('load', settle);
      cancelAnimationFrame(r1); clearTimeout(t1);
      base.forEach(ev => window.removeEventListener(ev, mark));
    };
  }, []);
}

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }, [pathname]);
  useStartAtTop();
  return (
    <>
      <Navbar />
      <main className="page"><Outlet /></main>
      <CartDrawer />
    </>
  );
}
