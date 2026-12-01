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
    const top = () => window.scrollTo(0, 0);
    top();                                               // refresh: always start at the very top, never at the old position
    let moved = false;                                   // once the visitor scrolls on purpose we stop forcing the top
    const mark = () => { moved = true; };
    ['wheel', 'touchmove', 'keydown', 'mousedown'].forEach(ev => window.addEventListener(ev, mark, { passive: true, once: true }));
    const onShow = (e) => { if (e.persisted) top(); };
    window.addEventListener('pageshow', onShow);
    // fonts/images arriving can move things once; make sure we still sit at the top right after that
    const t1 = setTimeout(() => { if (!moved) top(); }, 400);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!moved) top(); });
    window.addEventListener('load', () => { if (!moved) top(); }, { once: true });
    return () => {
      window.removeEventListener('pageshow', onShow); clearTimeout(t1);
      ['wheel', 'touchmove', 'keydown', 'mousedown'].forEach(ev => window.removeEventListener(ev, mark));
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
