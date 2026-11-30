// npm run voice:check  ->  validates brain.json and shows which replies still need a recording.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from './voice-manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brain = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/skull/brain.json'), 'utf8'));
const manifest = buildManifest();
const groups = new Set((brain.groups || []).map(g => g.id));
const errors = [], warns = [];
const seen = new Set();
const norm = s => String(s).toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/[^\w\s\u0600-\u06FF]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
const kwOwner = {};

for (const it of brain.intents) {
  if (seen.has(it.id)) errors.push(`duplicate id: ${it.id}`);
  seen.add(it.id);
  if (!groups.has(it.group)) errors.push(`${it.id}: group "${it.group}" is not in brain.groups`);
  for (const l of ['en', 'ar']) {
    for (const f of ['chip', 'answer', 'speak']) if (!(it[f] && it[f][l])) errors.push(`${it.id}: missing ${f}.${l}`);
    for (const k of (it.keywords && it.keywords[l]) || []) {
      const n = norm(k), key = `${l}:${n}`;
      if (kwOwner[key] && kwOwner[key] !== it.id) warns.push(`keyword "${k}" (${l}) used by ${kwOwner[key]} and ${it.id}`);
      kwOwner[key] = it.id;
    }
  }
}

console.log('\nGroup            replies   recorded EN/AR');
for (const g of brain.groups || []) {
  const list = brain.intents.filter(i => i.group === g.id);
  const en = list.filter(i => manifest.en.includes(i.id)).length;
  const ar = list.filter(i => manifest.ar.includes(i.id)).length;
  console.log(`${g.id.padEnd(16)} ${String(list.length).padStart(5)}     ${en}/${ar}`);
}
const missing = brain.intents.flatMap(i => ['en', 'ar'].filter(l => !manifest[l].includes(i.id)).map(l => `${i.id}.${l}`));
console.log(missing.length ? `\nStill to record (${missing.length}): ${missing.join(', ')}` : '\nEvery reply has both clips.');
const orphan = (fs.existsSync(path.join(ROOT, 'public/voice/clips')) ? fs.readdirSync(path.join(ROOT, 'public/voice/clips')) : [])
  .filter(f => /\.(en|ar)\.(mp3|ogg|m4a|wav)$/.test(f)).map(f => f.split('.')[0])
  .filter(id => !seen.has(id) && !(Object.values(brain.pages || {}).some(p => p.id === id)) && id !== (brain.fallback || {}).id);
if (orphan.length) warns.push(`clips with no intent in brain.json: ${[...new Set(orphan)].join(', ')}`);
warns.forEach(w => console.log('warn:', w));
errors.forEach(e => console.log('ERROR:', e));
if (errors.length) process.exit(1);
