import baseBrain from './brain.json';

/*
  Mr. Skull's understanding. Runs fully in the browser: no server, no API key, no cost.
  compile(brain) -> { match, score, byId, chipsFor, ... }. The site uses the default engine built from brain.json;
  the dashboard (/skull-lab) compiles its draft brain to test phrases live.
*/
export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const LATIN = /^[a-z0-9 ]+$/;
function hits(text, kw) {
  if (LATIN.test(kw)) return (' ' + text + ' ').includes(' ' + kw + ' ');   // "hi" must not match "this"
  return text.includes(kw);                                                  // Arabic: prefixes like ال/ب/و
}
const kwScore = (kw) => kw.split(' ').length * 2 + kw.length / 10;

export function compile(brain) {
  const prepared = (brain.intents || []).map((it) => ({
    it, kws: [...((it.keywords || {}).en || []), ...((it.keywords || {}).ar || [])].map(normalize).filter(Boolean),
  }));
  // Every category with its score for a sentence, best first (used by the dashboard test box)
  const rank = (spoken) => {
    const text = normalize(spoken);
    return prepared.map(({ it, kws }) => {
      let score = 0, by = '';
      if (text) for (const kw of kws) if (hits(text, kw)) { const s = kwScore(kw); if (s > score) { score = s; by = kw; } }
      return { it, score, by };
    }).sort((a, b) => b.score - a.score);
  };
  const match = (spoken) => { const r = rank(spoken)[0]; return r && r.score >= 2 ? r.it : null; };
  const byId = (id) => (brain.intents || []).find((i) => i.id === id) || null;
  const pageInfo = (pathname) => {
    const clean = pathname.replace(/\/+$/, '') || '/';
    return brain.pages[clean] || brain.pages['*'];
  };
  const chips = () => (brain.chips_order || (brain.intents || []).map((i) => i.id)).map(byId).filter((i) => i && i.chip);
  return { match, rank, byId, pageInfo, chips, brain };
}

const engine = compile(baseBrain);
export const { match, byId, pageInfo, chips } = engine;
export const chipsFor = () => chips();
export const prompts = { options: baseBrain.options_prompt, listening: baseBrain.listening, fallback: baseBrain.fallback };
export const answerOf = (it, lang) => (it && it.answer ? it.answer[lang] || it.answer.en : '');

// Questions the skull could not answer are kept on this device (console: skullMisses()); the dashboard lists them.
export function logMiss(text, lang) {
  try {
    const list = JSON.parse(localStorage.getItem('skullMisses') || '[]');
    list.push({ text, lang, at: new Date().toISOString() });
    localStorage.setItem('skullMisses', JSON.stringify(list.slice(-200)));
  } catch (e) {}
}
if (typeof window !== 'undefined') {
  window.skullMisses = () => { try { return JSON.parse(localStorage.getItem('skullMisses') || '[]'); } catch (e) { return []; } };
}
