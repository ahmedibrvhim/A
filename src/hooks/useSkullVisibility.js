import { useCallback, useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase.js';

/*
  Which skull replies regular users can see.
  Stored in Firestore: appState/skullClips  ->  { show: { <replyId>: true | false } }
  (appState is already readable by everyone and writable by the admin only, so firestore.rules needs no change.)
  No entry for a reply = its default: visible, unless brain.json marks it "adminOnly": true.
*/
const REF = () => doc(db, 'appState', 'skullClips');

export function useSkullVisibility() {
  const [show, setShow] = useState({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    return onSnapshot(
      REF(),
      (snap) => { setShow((snap.exists() && snap.data().show) || {}); setLoaded(true); },
      () => { setShow({}); setLoaded(true); }          // unreadable = defaults (adminOnly replies stay hidden)
    );
  }, []);

  // ids: one id or a list; value: true = show to users, false = hide from users
  const setShown = useCallback((ids, value) => {
    const list = Array.isArray(ids) ? ids : [ids];
    const patch = {};
    for (const id of list) patch[id] = !!value;
    return setDoc(REF(), { show: patch }, { merge: true });
  }, []);

  return { show, loaded, setShown };
}
