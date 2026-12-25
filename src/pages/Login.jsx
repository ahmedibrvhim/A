import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import Avatar from '../components/Avatar.jsx';

const messages = {
  'auth/popup-blocked': 'المتصفح منع نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى.',
  'auth/unauthorized-domain': 'هذا الموقع غير مضاف إلى النطاقات المسموح بها في Firebase.',
  'auth/operation-not-allowed': 'تسجيل الدخول بجوجل غير مفعّل في Firebase.',
  'auth/network-request-failed': 'تعذّر الاتصال. تأكد من الإنترنت وحاول مرة أخرى.',
};
// The user closed the window: not an error worth showing.
const ignored = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'];

function GoogleLogo() {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M47 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.9c-.6 3-2.2 5.5-4.700 7.200l7.6 5.9c4.4-4.1 7.200-10.200 7.200-17.6z" />
      <path fill="#FBBC05" d="M10.500 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.200.8-4.6l-7.900-6.2C1 16.5 0 20.1 0 24s1 7.500 2.600 10.800l7.900-6.200z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.900-2.1 15.800-5.800l-7.600-5.9c-2.1 1.4-4.9 2.300-8.200 2.300-6.3 0-11.600-4.2-13.500-10l-7.900 6.2C6.500 42.600 14.6 48 24 48z" />
    </svg>
  );
}

export default function Login() {
  const { loading, signedIn, name, profile, login, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  async function handleLogin() {
    setBusy(true);
    setError('');
    try {
      await login();
      navigate('/home', { replace: true });
    } catch (e) {
      console.error(e);
      if (!ignored.includes(e.code)) setError(messages[e.code] || 'حدث خطأ أثناء تسجيل الدخول. حاول مرة أخرى.');
      setBusy(false);
    }
  }

  return (
    <section className="login-card" aria-busy={loading || busy}>
      <Avatar />
      {loading ? (
        <p className="login-text">جارٍ التحميل…</p>
      ) : signedIn ? (
        <>
          <h1>{name}</h1>
          {profile && <p className="login-text">{[profile.level, profile.subject].filter(Boolean).join(' - ')}</p>}
          <Link to="/home" className="btn">الذهاب للرئيسية</Link>
          <button type="button" className="text-btn" onClick={logout}>تسجيل الخروج</button>
        </>
      ) : (
        <>
          <h1>تسجيل الدخول</h1>
          <p className="login-text">سجّل بحساب جوجل للمتابعة إلى منصة الحوت</p>
          <button type="button" className="google-btn" onClick={handleLogin} disabled={busy}>
            <GoogleLogo />
            {busy ? 'جارٍ تسجيل الدخول…' : 'المتابعة باستخدام جوجل'}
          </button>
          {error && <p className="login-error" role="alert">{error}</p>}
          <Link to="/home" className="text-btn">المتابعة كزائر</Link>
        </>
      )}
    </section>
  );
}
