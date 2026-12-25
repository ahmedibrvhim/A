import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { levels, subjects } from '../levels.js';
import Icon from './Icon.jsx';
import PhotoEditor from './PhotoEditor.jsx';

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Arabic digits become 0-9, letters become capitals
const cleanCode = (v) => v.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\s/g, '').toUpperCase();

// Accept Arabic digits, spaces and +20
const cleanPhone = (v) =>
  v.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[\s-]/g, '').replace(/^(\+|00)20/, '0');

export default function ProfileDialog() {
  const { isAdmin, name: shownName, profile, profileError, saveProfile, closeProfile } = useAuth();
  const ref = useRef(null);
  const [form, setForm] = useState(() => {
    const saved = { name: isAdmin ? shownName : '', level: '', subject: '', phone: '', code: '', photo: '', ...profile };
    return { ...saved, level: levels.includes(saved.level) ? saved.level : '' };
  });
  const [picked, setPicked] = useState(null); // picture being edited
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(profileError);

  useEffect(() => {
    if (!ref.current.open) ref.current.showModal();
  }, []);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function pickPhoto(e) {
    const file = e.target.files[0];
    e.target.value = ''; // allows choosing the same file again
    if (!file) return;
    try {
      setPicked(await loadImage(file));
      setError('');
    } catch {
      setError('تعذّر فتح الصورة. اختر صورة JPG أو PNG.');
    }
  }

  async function submit(e) {
    e.preventDefault();
    const name = form.name.trim();
    const phone = cleanPhone(form.phone);
    if (name.length < 2) return setError('اكتب اسمك.');
    if (!(isAdmin && !phone) && !/^01[0125]\d{8}$/.test(phone)) return setError('اكتب رقم موبايل صحيح من 11 رقمًا، مثل 01012345678.');
    if (!isAdmin && (!form.level || !form.subject)) return setError('اختر الصف والمادة.');
    const code = cleanCode(form.code);
    if (!isAdmin && !/^[A-Z0-9]{3,12}$/.test(code)) return setError('اكتب الكود: من 3 إلى 12 رقمًا أو حرفًا إنجليزيًا.');
    setBusy(true);
    setError('');
    try {
      await saveProfile({ name, phone, ...(!isAdmin && { level: form.level, subject: form.subject, code }), photo: form.photo });
    } catch (err) {
      console.error(err);
      setError(err.code === 'code-taken' ? 'هذا الكود مستخدم بالفعل. اختر كودًا آخر.' : 'لم يتم الحفظ. تأكد من الإنترنت وحاول مرة أخرى.');
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="profile-dialog" onClose={closeProfile} aria-labelledby="profile-title">
      <form onSubmit={submit}>
        <h2 id="profile-title">ملفك الشخصي</h2>

        {picked ? (
          <PhotoEditor
            image={picked}
            onCancel={() => setPicked(null)}
            onDone={(photo) => { setForm((f) => ({ ...f, photo })); setPicked(null); }}
          />
        ) : (
          <label className="photo-pick">
            <span className="avatar">
              {form.photo ? <img src={form.photo} alt="" /> : <Icon name="user" />}
            </span>
            <span className="text-btn">{form.photo ? 'تغيير الصورة' : 'إضافة صورة'}</span>
            <input type="file" accept="image/*" className="sr-only" onChange={pickPhoto} />
          </label>
        )}

        <label className="field">
          الاسم
          <input value={form.name} onChange={set('name')} autoComplete="name" maxLength={40} required />
        </label>
        {!isAdmin && (
          <>
            <label className="field">
              الكود
              <input dir="ltr" value={form.code} onChange={set('code')} autoComplete="off" maxLength={12} required />
            </label>
        <label className="field">
          المرحلة الدراسية
          <select value={form.level} onChange={set('level')} required>
            <option value="" disabled>اختر صفك</option>
            {levels.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="field">
          المادة
          <select value={form.subject} onChange={set('subject')} required>
            <option value="" disabled>اختر المادة</option>
            {subjects.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
          </>
        )}
        <label className="field">
          رقم الموبايل
          <input type="tel" dir="ltr" value={form.phone} onChange={set('phone')} autoComplete="tel" placeholder="01012345678" required={!isAdmin} />
        </label>

        {error && <p className="login-error" role="alert">{error}</p>}

        <button type="submit" className="btn" disabled={busy || Boolean(picked)}>{busy ? 'جارٍ الحفظ…' : 'حفظ البيانات'}</button>
        <button type="button" className="text-btn" onClick={closeProfile}>لاحقًا</button>
      </form>
    </dialog>
  );
}
