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
    const onShow = (e) => { if (e.persisted) top(); };
    window.addEventListener('pageshow', onShow);
    // fonts/images arriving can move things once; make sure we still sit at the top right after that
    const t1 = setTimeout(() => { if (window.scrollY < 120) top(); }, 400);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (window.scrollY < 120) top(); });
    return () => { window.removeEventListener('pageshow', onShow); clearTimeout(t1); };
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
