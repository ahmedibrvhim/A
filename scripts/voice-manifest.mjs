// Scans public/voice/clips and writes manifest.json, so the folder itself is the source of truth:
// a clip that is not in the folder is not in the manifest, so the site never shows a button for it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VOICE_DIR = path.join(ROOT, 'public/voice');
export const CLIPS_DIR = path.join(VOICE_DIR, 'clips');
const EXTS = ['mp3', 'ogg', 'm4a', 'wav'];
const LANGS = ['en', 'ar'];
const WELCOME = { en: 'welcEn', ar: 'welcAr' };

export function buildManifest() {
  const brain = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/skull/brain.json'), 'utf8'));
  const ids = [
    ...brain.intents.map(i => i.id),
    ...Object.values(brain.pages || {}).map(p => p.id),
    brain.fallback && brain.fallback.id,
  ].filter(Boolean);

  const files = fs.existsSync(CLIPS_DIR) ? fs.readdirSync(CLIPS_DIR) : [];
  const manifest = { en: [], ar: [], ext: {}, welcome: {} };

  for (const lang of LANGS) {
    for (const id of ids) {
      const ext = EXTS.find(e => files.includes(`${id}.${lang}.${e}`));
      if (!ext) continue;
      manifest[lang].push(id);
      manifest.ext[`${id}.${lang}`] = ext;
    }
    // welcome clip: accepted in clips/ (where yours are) or one level up in voice/
    for (const [dir, url] of [[CLIPS_DIR, '/voice/clips/'], [VOICE_DIR, '/voice/']]) {
      const ext = EXTS.find(e => fs.existsSync(path.join(dir, `${WELCOME[lang]}.${e}`)));
      if (ext) { manifest.welcome[lang] = `${url}${WELCOME[lang]}.${ext}`; break; }
    }
  }
  return manifest;
}

export function writeManifest() {
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  const file = path.join(CLIPS_DIR, 'manifest.json');
  const next = JSON.stringify(buildManifest());
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (next !== prev) fs.writeFileSync(file, next);   // only when changed (avoids reload loops)
  return next !== prev;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeManifest();
  console.log(fs.readFileSync(path.join(CLIPS_DIR, 'manifest.json'), 'utf8'));
}
