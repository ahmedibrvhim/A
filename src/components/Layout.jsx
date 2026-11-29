import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import CartDrawer from './CartDrawer.jsx';
import SkullSpeaker from './SkullSpeaker.jsx';

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <>
      <Navbar />
      <main className="page"><Outlet /></main>
      <CartDrawer />
      {/* On the home page the big skull lives in the hero; everywhere else a small one follows you */}
      {pathname !== '/' && <SkullSpeaker floating />}
    </>
  );
}
