// node scripts/caption-test.mjs -> checks the caption sync on synthetic "speech" (bursts of tone with known word times).
import fs from 'node:fs';
import { buildWords, analyseSamples, alignPauses, mapPos, voicedAt, wordAt, fallbackWordAt } from '../src/skull/captionSync.js';

const brain = JSON.parse(fs.readFileSync(new URL('../src/skull/brain.json', import.meta.url)));
const SR = 16000;
let fails = 0;

// synthesize: each word = tone burst whose length follows the word weight * pace (random +-35 %), micro-gap 50 ms between
// syllable-ish pieces, pauses at written punctuation (comma ~ 0.25 s, stop ~ 0.45 s), a random subset of commas skipped
function synth(data, seed, { pace = 0.2, skipCommas = 0.4, lead = 0.3 } = {}) {
  let s = seed; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const segs = []; let t = lead; const truth = [];
  data.words.forEach((_, i) => {
    const w = (data.cum[i] - (data.cum[i - 1] || 0)) * pace * (0.7 + rnd() * 0.6);
    truth.push({ start: t, end: t + w }); segs.push([t, t + w]); t += w + 0.05;
    const k = data.kind[i];
    if (i < data.words.length - 1) { if (k === 2) t += 0.42 + rnd() * 0.1; else if (k === 1 && rnd() > skipCommas) t += 0.22 + rnd() * 0.1; }
  });
  const ch = new Float32Array(Math.ceil((t + 0.4) * SR));
  for (const [a, b] of segs) for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) ch[i] = 0.4 * Math.sin(i * 0.2) * (0.6 + 0.4 * Math.sin(i * 0.0013));
  return { ch, truth, dur: ch.length / SR };
}

for (const lang of ['en', 'ar']) {
  for (const it of [...brain.intents, { id: 'welcome', answer: { en: brain.welcome.text.en, ar: brain.welcome.text.ar } }]) {
    const text = it.answer[lang]; const data = buildWords(text);
    if (data.words.length < 6) continue;
    let worst = 0, worstFb = 0, n = 0;
    for (let seed = 1; seed <= 5; seed++) {
      const { ch, truth, dur } = synth(data, seed * 7919);
      const env = analyseSamples(ch, SR); if (!env) { console.log('NO ENV', it.id); fails++; continue; }
      const A = alignPauses(env, data);
      for (let i = 0; i < data.words.length; i++) {
        const mid = (truth[i].start + truth[i].end) / 2;
        const got = wordAt(data, mapPos(A, voicedAt(env, mid))), fb = fallbackWordAt(data, mid, dur);
        worst = Math.max(worst, Math.abs(got - i)); worstFb = Math.max(worstFb, Math.abs(fb - i)); n++;
      }
    }
    const ok = worst <= 1;
    if (!ok) fails++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${lang} ${it.id.padEnd(18)} words ${String(data.words.length).padStart(3)}  worst error: ${worst} word(s)   (plain time-ratio would be off by ${worstFb})`);
  }
}
// phrases never empty / overlapping / longer than 5 words
for (const it of brain.intents) for (const l of ['en', 'ar']) {
  const d = buildWords(it.answer[l]); let next = 0;
  for (const p of d.phrases) { if (p.from !== next || p.to < p.from || p.to - p.from + 1 > 5) { console.log('BAD PHRASES', it.id, l, JSON.stringify(d.phrases)); fails++; break; } next = p.to + 1; }
  if (next !== d.words.length) { console.log('PHRASES DO NOT COVER', it.id, l); fails++; }
}
console.log(fails ? `\n${fails} problem(s)` : '\nAll good.');
process.exit(fails ? 1 : 0);
