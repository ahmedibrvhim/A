# A — React site

Vite + React + Firebase. English / Arabic (RTL) with a toggle in the menu.

## Run locally
    npm install
    npm run dev

## Deploy (Vercel)
Framework preset: Vite · Build command: `npm run build` · Output directory: `dist`.
`vercel.json` already contains the SPA rewrite and the Cross-Origin-Opener-Policy header Google sign-in needs.

## Where things are
- `src/i18n/translations.js` — all English and Arabic text
- `src/styles.css` — colors, fonts, spacing (see `:root`)
- `src/firebase.js` — Firebase config and ADMIN_EMAILS
- `src/pages/` — Home, Courses, Login, Checkout, Admin, Privacy
- `public/course-viewer.html` — the book reader (kept as a standalone page; restyled, not rewritten)
- `public/course-viewer.html` also has its own English / Arabic interface text (the `viewer-i18n` script near the top). It reads the same saved language as the main site (`brandA_lang`) and has its own language button in the top bar. This is separate from the AR / EN switch that changes the PDF.
