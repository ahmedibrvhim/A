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
    // Only ever move the page when it is really scrolled down (scrollY > 0). Never touch it while it is at / pulled past the top
    // (pull-to-refresh on a phone) and never once the visitor has started scrolling.
    let moved = false;
    const top = () => { if (!moved && window.scrollY > 0) window.scrollTo(0, 0); };
    const mark = () => { moved = true; };
    const evs = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    evs.forEach(ev => window.addEventListener(ev, mark, { passive: true, once: true }));
    top();
    window.addEventListener('load', top, { once: true });
    const t1 = setTimeout(top, 500);
    return () => { clearTimeout(t1); window.removeEventListener('load', top); evs.forEach(ev => window.removeEventListener(ev, mark)); };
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
