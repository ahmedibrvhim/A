import { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDoc, writeBatch } from 'firebase/firestore/lite';
import { auth, db, googleProvider } from './firebase.js';
import { levels, subjects } from './levels.js';
import { ADMIN_EMAILS, ADMIN_NAME } from './admin.js';

const AuthContext = createContext(null);
const empty = { uid: null, data: null, error: '' };

export function AuthProvider({ children }) {
  // undefined = still checking, null = guest, object = signed in
  const [account, setAccount] = useState(undefined);
  const [record, setRecord] = useState(empty); // the saved profile of one user
  const [editing, setEditing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const uid = account?.uid;

  useEffect(() => onAuthStateChanged(auth, setAccount), []);

  useEffect(() => {
    setRecord(empty);
    setEditing(false);
    setDismissed(false);
    if (!uid) return;
    let current = true;
    getDoc(doc(db, 'users', uid))
      .then((snap) => current && setRecord({ uid, data: snap.data() || null, error: '' }))
      .catch((e) => {
        console.error(e);
        if (current) setRecord({ uid, data: null, error: 'تعذّر تحميل بياناتك. تأكد من الإنترنت.' });
      });
    return () => { current = false; };
  }, [uid]);

  const loading = account === undefined || Boolean(uid && record.uid !== uid);
  const signedIn = Boolean(account);
  const profile = !loading && signedIn ? record.data : null;

  // older profiles without a secondary grade or a subject are asked again
  const isAdmin = Boolean(account?.emailVerified && ADMIN_EMAILS.includes(account.email));
  const complete = isAdmin || Boolean(profile?.code) && levels.includes(profile?.level) && subjects.includes(profile?.subject);

  // merge: an empty picture never erases a saved one
  async function saveProfile({ photo, ...fields }) {
    const data = photo ? { ...fields, photo } : fields;
    const codeRef = data.code && doc(db, 'codes', data.code);
    const takenByOther = async () => {
      const snap = await getDoc(codeRef);
      if (snap.exists() && snap.data().uid !== uid) throw Object.assign(new Error('code taken'), { code: 'code-taken' });
      return snap.exists();
    };
    const mine = codeRef ? await takenByOther() : true;
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid), data, { merge: true });
    if (!mine) batch.set(codeRef, { uid });
    // changing the code frees the old one
    const old = record.data?.code;
    if (data.code && old && old !== data.code) batch.delete(doc(db, 'codes', old));
    try {
      await batch.commit();
    } catch (e) {
      if (codeRef) await takenByOther(); // someone took it a moment earlier
      throw e;
    }
    setRecord((r) => ({ uid, data: { ...r.data, ...data }, error: '' }));
    setEditing(false);
  }

  // The name and picture come only from the profile, never from Google.
  const value = {
    loading,
    signedIn,
    profile,
    isAdmin,
    profileError: record.error,
    name: profile?.name || (isAdmin ? ADMIN_NAME : signedIn ? 'طالب جديد' : 'زائر'),
    photo: profile?.photo || null,
    profileOpen: signedIn && !loading && (editing || (!complete && !dismissed)),
    openProfile: () => setEditing(true),
    closeProfile: () => { setEditing(false); setDismissed(true); },
    saveProfile,
    login: () => signInWithPopup(auth, googleProvider),
    logout: () => signOut(auth),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
