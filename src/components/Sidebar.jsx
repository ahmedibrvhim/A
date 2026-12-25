import { useEffect, useRef } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { links, adminLinks } from '../links.js';
import Icon from './Icon.jsx';
import Avatar from './Avatar.jsx';
import { useAuth } from '../auth.jsx';

export default function Sidebar({ open, onClose }) {
  const closeRef = useRef(null);
  const { loading, signedIn, name, profile, isAdmin, openProfile, logout } = useAuth();

  useEffect(() => {
    if (!open) return;
    closeRef.current.focus();
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  return (
    <div className={open ? 'drawer is-open' : 'drawer'}>
      <div className="backdrop" onClick={onClose} aria-hidden="true" />
      <aside id="sidebar" className="sidebar" role="dialog" aria-modal="true" aria-label="القائمة الجانبية">
        <div className={isAdmin ? 'user-card is-admin' : 'user-card'}>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="إغلاق القائمة">
            <Icon name="close" />
          </button>
          <Avatar />
          <p className="user-name">{loading ? '…' : name}</p>
          {isAdmin ? (
            <p className="admin-badge">المعلم - مدير المنصة</p>
          ) : profile ? (
            <dl className="user-details">
              <div><dt>الكود</dt><dd dir="ltr">{profile.code || 'لم يحدد'}</dd></div>
              <div><dt>المرحلة</dt><dd>{profile.level}</dd></div>
              <div><dt>المادة</dt><dd>{profile.subject || 'لم تحدد'}</dd></div>
              <div><dt>الموبايل</dt><dd dir="ltr">{profile.phone}</dd></div>
            </dl>
          ) : (
            <p className="user-status">{signedIn ? 'أكمل بياناتك' : 'سجّل الدخول لإنشاء ملفك'}</p>
          )}
          {loading ? null : signedIn ? (
            <div className="user-actions">
              <button type="button" className="login-btn" onClick={() => { onClose(); openProfile(); }}>تعديل الملف</button>
              <button type="button" className="login-btn is-quiet" onClick={logout}>خروج</button>
            </div>
          ) : (
            <Link to="/login" className="login-btn" onClick={onClose}>تسجيل الدخول</Link>
          )}
        </div>

        <nav className="sidebar-links" aria-label="القائمة الجانبية">
          {(isAdmin ? [...links, ...adminLinks] : links).map(({ to, label, icon }, i) => (
            <NavLink key={to} to={to} onClick={onClose} style={{ '--i': i }}>
              <Icon name={icon} />
              {label}
            </NavLink>
          ))}
        </nav>

        <Link to="/" className="sidebar-exit" onClick={onClose}>
          <Icon name="back" />
          الصفحة الأولى
        </Link>
      </aside>
    </div>
  );
}
