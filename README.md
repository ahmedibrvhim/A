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

## Face Symmetry page (`/symmetry`)
100% client-side. Menu link "Symmetry" / "تماثل الوجه".
- `src/pages/Symmetry.jsx` — page flow (upload → analyse → skull verdict → editor → dashboard)
- `src/symmetry/math.js` — all formulas (Euler angles, 3D un-rotation, reflection, pin score, mask IoU, midline search). Test: `node scripts/symmetry-test.mjs`
- `src/symmetry/pipeline.js` — MediaPipe FaceLandmarker + ImageSegmenter, roll correction, pose gate. Model/WASM files are served from `public/models` (filled by `scripts/fetch-models.mjs`, which runs before `npm run dev` and `npm run build`; you can also run `npm run models` once and commit the files). If a file is missing the page falls back to the public CDN. Download progress comes from `subscribeModelProgress`.
- `src/components/SymmetryEditor.jsx` — layered canvas, brush/eraser, pins, midline, loupe
- `src/components/SkullOracle.jsx` — skull + speech cloud that types the verdict and score
- `src/symmetry/parsing/` — anatomical face parsing, nose analysis, feature scores. See `docs/face-parsing.md` (**includes a licence restriction on the model**). Tests: `npm test`
- `@mediapipe/tasks-vision` is pinned to 1.4.0 (must match `TASKS_VISION_VERSION` in pipeline.js) and loaded lazily.
