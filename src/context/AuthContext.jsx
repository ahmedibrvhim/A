import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signOut as fbSignOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../firebase.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  // Login/register set this while they are creating the user doc, so the
  // "removed account" check below does not sign them out mid-flow.
  const busyRef = useRef(false);

  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      // Let the page know who is signed in straight away (no waiting on the network)...
      setUser(u);
      setReady(true);
      // ...and run the "removed account" check in the background. If the account was deleted, sign out then.
      if (u && !busyRef.current) {
        getDoc(doc(db, 'users', u.uid)).then(async (snap) => {
          if (snap.exists() || busyRef.current) return;
          sessionStorage.setItem('accountRemoved', '1');
          await fbSignOut(auth);
          localStorage.removeItem('brandA_user');
          setUser(null);
        }).catch(() => { /* network error: let them through */ });
      }
    });
  }, []);

  const signOut = () => fbSignOut(auth).then(() => localStorage.removeItem('brandA_user'));

  return (
    <AuthContext.Provider value={{ user, ready, busyRef, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
