import { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar.jsx';
import Sidebar from './Sidebar.jsx';
import ProfileDialog from './ProfileDialog.jsx';
import { useAuth } from '../auth.jsx';

// Navbar + sidebar shared by every page after the intro.
export default function Layout() {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const wasOpen = useRef(false);
  const { profileOpen } = useAuth();
  const { pathname } = useLocation();
  const close = useCallback(() => setOpen(false), []);

  // Close when the page changes (also covers the browser's back button).
  useEffect(close, [pathname, close]);

  // Give focus back to the menu button after closing.
  useEffect(() => {
    if (wasOpen.current && !open) menuRef.current.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  return (
    <div className="app">
      <Navbar ref={menuRef} open={open} onMenu={() => setOpen(true)} />
      <Sidebar open={open} onClose={close} />
      <main className="page">
        <Outlet />
      </main>
      {profileOpen && <ProfileDialog />}
    </div>
  );
}
