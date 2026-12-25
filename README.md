# منصة الحوت في الدراسات والتاريخ

React + Vite + CSS.

## Run
    npm install
    npm run dev

## Deploy (Vercel)
Framework: Vite · Build: `npm run build` · Output: `dist`

## Files
- `src/pages/Intro.jsx` — first page (picture, title, button)
- `src/pages/Home.jsx` — home page (empty for now)
- `src/components/` — navbar, sidebar and the layout that holds them
- `src/links.js` — menu names and addresses
- `src/firebase.js` — Firebase project settings
- `src/auth.jsx` — Google sign-in and sign-out
- `src/pages/Login.jsx` — login page (`/login`)
- `src/styles.css` — colors, sizes, animation
- `src/assets/hero-pic.jpg` — circle picture (`hero-pic-original.jpg` is your full picture)

## Firebase console (needed once)
1. Authentication → Get started → Sign-in method → Google → Enable → pick a support email → Save.
2. Authentication → Settings → Authorized domains → add `localhost` (for testing) and your Vercel domain.

## Profiles (needed once, or saving will fail)
3. Firestore Database → Create database → production mode.
4. Firestore Database → Rules → paste the contents of `firestore.rules` → Publish.

Name, code, grade, subject, phone and picture are stored in `users/{uid}`. Grades and subjects are listed in `src/levels.js`.
