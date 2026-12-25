import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import CartDrawer from './CartDrawer.jsx';

/*
  Always open a page at its very top. Phones restore the previous scroll position on reload / back,
  which could leave the home page resting with the skull half under the top bar.
*/
/*
  No pull-down-to-refresh on this site.
  On iPhone Chrome a pull-to-refresh left the page's scroll state broken (top bar stuck over the skull, further pulls refused).
  So while the page is at the very top, a downward drag does nothing (like there is no "before the top"), and the page is
  never reloaded by pulling. Scrolling down and back up works as normal; the list inside the question pop-up keeps its own scroll.
*/
function useNoPullRefresh() {
  useEffect(() => {
    try { if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'; } catch (e) {}

    // 1) tell the browser not to chain overscroll into refresh / bounce (iOS 16+, Chrome)
    const root = document.documentElement, body = document.body;
    const prevR = root.style.overscrollBehaviorY, prevB = body.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = 'none'; body.style.overscrollBehaviorY = 'none';

    // 2) older iPhone browsers ignore that: cancel any downward drag that starts / continues while the page is at the top
    let lastY = 0;
    const ts = (e) => { lastY = e.touches[0].clientY; };
    const tm = (e) => {
      const y = e.touches[0].clientY, dy = y - lastY; lastY = y;
      if (e.touches.length > 1) return;                                   // pinch zoom
      if (window.scrollY > 0 || dy <= 0) return;                          // not at the top, or dragging up
      if (e.target.closest && e.target.closest('.skull-sheet-body')) return;   // the pop-up list handles its own scroll
      if (e.cancelable) e.preventDefault();
    };
    document.addEventListener('touchstart', ts, { passive: true });
    document.addEventListener('touchmove', tm, { passive: false });

    // 3) if the page ever loads already scrolled by itself (restored position), start at the top — until the visitor touches it
    let touched = false;
    const mark = () => { touched = true; };
    const evs = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    evs.forEach(ev => window.addEventListener(ev, mark, { passive: true, once: true }));
    const fix = () => { if (!touched && window.scrollY > 0) window.scrollTo(0, 0); };
    fix();
    window.addEventListener('load', fix, { once: true });
    window.addEventListener('pageshow', fix);
    const iv = setInterval(fix, 150);
    const stop = setTimeout(() => clearInterval(iv), 3000);

    return () => {
      root.style.overscrollBehaviorY = prevR; body.style.overscrollBehaviorY = prevB;
      document.removeEventListener('touchstart', ts); document.removeEventListener('touchmove', tm);
      clearInterval(iv); clearTimeout(stop);
      window.removeEventListener('load', fix); window.removeEventListener('pageshow', fix);
      evs.forEach(ev => window.removeEventListener(ev, mark));
    };
  }, []);
}

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useNoPullRefresh();
  return (
    <>
      <Navbar />
      <main className="page"><Outlet /></main>
      <CartDrawer />
    </>
  );
}
