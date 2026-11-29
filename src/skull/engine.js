import brain from './brain.json';

/*
  Mr. Skull's understanding. Runs fully in the browser: no server, no API key, no cost.
  Text in -> best matching intent out. All knowledge lives in brain.json.
*/

// Make Arabic/English text comparable: no diacritics, unified letter shapes, no punctuation.
export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const LATIN = /^[a-z0-9 ]+$/;
const prepared = brain.intents.map((it) => {
  const kws = [...(it.keywords.en || []), ...(it.keywords.ar || [])]
    .map(normalize).filter(Boolean);
  return { it, kws };
});

function hits(text, kw) {
  // Latin keywords must match whole words ("hi" must not match "this"); Arabic matches inside words (prefixes like ال/ب/و).
  if (LATIN.test(kw)) return (' ' + text + ' ').includes(' ' + kw + ' ');
  return text.includes(kw);
}

export function match(spoken) {
  const text = normalize(spoken);
  if (!text) return null;
  let best = null, bestScore = 0;
  for (const { it, kws } of prepared) {
    let score = 0;
    for (const kw of kws) {
      if (hits(text, kw)) score = Math.max(score, kw.split(' ').length * 2 + kw.length / 10);
    }
    if (score > bestScore) { best = it; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}

export const byId = (id) => brain.intents.find((i) => i.id === id) || null;

export function pageInfo(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return brain.pages[clean] || brain.pages['*'];
}

// Which option buttons to show on this page (about six, never the page you are already on).
export function chipsFor(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const skip = { '/': 'go_home', '/courses': 'go_courses', '/checkout': 'go_checkout', '/login': 'go_login' }[clean];
  return brain.chips_order
    .filter((id) => id !== skip && !(id === 'how_it_works' && clean !== '/'))
    .slice(0, 6)
    .map(byId)
    .filter(Boolean);
}

export const prompts = { options: brain.options_prompt, listening: brain.listening, fallback: brain.fallback };
export const answerOf = (it, lang) => (it.answer ? it.answer[lang] || it.answer.en : '');

// Questions the skull could not answer are kept on this device so you can see what people really ask
// (open the browser console and type  skullMisses()  ). Add them to brain.json to make him smarter.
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
