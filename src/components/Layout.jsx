import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import CartDrawer from './CartDrawer.jsx';

/*
  Phones (iOS): after a fast swipe up, the page can come to rest a few dozen pixels short of the very top
  (the browser toolbar expanding eats the end of the glide), leaving the first part of the page hidden under the navbar.
  When scrolling stops while moving upward and we are within SNAP px of the top, finish the trip to 0.
  It never acts while a finger is on the screen, only when moving up, and only on small screens.
*/
const SNAP = 160;
function useSnapToTop() {
  useEffect(() => {
    let timer = 0, last = window.scrollY, up = false, touching = false;
    const small = () => window.innerWidth <= 860;
    const settle = () => {
      clearTimeout(timer);
      if (touching || !small() || !up) return;
      timer = setTimeout(() => {
        const y = window.scrollY;
        if (!touching && y > 0 && y < SNAP) window.scrollTo(0, 0);
      }, 160);
    };
    const onScroll = () => {
      const y = window.scrollY;
      if (y < last) up = true; else if (y > last) up = false;
      last = y;
      settle();
    };
    const onStart = () => { touching = true; clearTimeout(timer); };
    const onEnd = () => { touching = false; settle(); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    window.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, []);
}

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useSnapToTop();
  return (
    <>
      <Navbar />
      <main className="page"><Outlet /></main>
      <CartDrawer />
    </>
  );
}
