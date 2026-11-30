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

## Mr. Skull assistant
- `src/skull/brain.json` — everything he knows (page descriptions, questions/answers, keywords, option buttons). Edit it to make him smarter.
- `src/skull/engine.js` — matching (runs in the browser, free, no API).
- `src/components/SkullSpeaker.jsx` — the skull: intro, press-to-talk, options, navigation. Big on Home, floating on other pages.
- `Mr_Skull_Clips.ipynb` (next to this folder) — Colab notebook that voices every answer in `brain.json` (and the welcome) with his cloned voice → unzip `skull-voice-pack.zip` over the project; everything lands in `public/voice/clips/`.
- **Clips only:** the skull never uses a browser voice and shows no text of its own. Welcome = clip `welcome.<lang>.mp3`, played once per session on the first tap, then the comm buttons appear. A button shows only if its clip is in `manifest.json`. While a clip plays its transcript (`answer` / `welcome.text` in `brain.json`) is shown, and it clears when the voice ends.
- Unanswered questions are saved on the visitor's device; in the browser console type `skullMisses()` to see them.
- Speech recognition uses the browser's built-in engine (Chrome/Edge/Safari). Other browsers get a text box instead.
