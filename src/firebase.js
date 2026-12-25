import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore/lite';

// Web config from the Firebase console. These values are meant to be public;
// access is protected by "Authorized domains" and your security rules.
const firebaseConfig = {
  apiKey: 'AIzaSyAffGPMDGvk8Xecxg786gwp_vTntLTOX8g',
  authDomain: 'mohamedelmorsy.firebaseapp.com',
  projectId: 'mohamedelmorsy',
  storageBucket: 'mohamedelmorsy.firebasestorage.app',
  messagingSenderId: '472590715301',
  appId: '1:472590715301:web:ed1118ee58786811f9004c',
  measurementId: 'G-N24XHJ7MEX',
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
auth.languageCode = 'ar';

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
