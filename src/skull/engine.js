import brain from './brain.json';

/*
  Skull engine: connects brain.json (what he says) with public/voice/clips (the recordings).
  A reply is offered only when its clip exists, so the options always match what can really be played.
*/
const MANIFEST_URL = '/voice/clips/manifest.json';
const CLIPS = '/voice/clips/';

let manifestPromise = null;
export function loadManifest(force = false) {
  if (!manifestPromise || force) {
    manifestPromise = fetch(MANIFEST_URL, { cache: 'no-cache' })
      .then(r => (r.ok ? r.json() : {}))
      .catch(() => ({}));            // missing / unreadable manifest = no clips
  }
  return manifestPromise;
}

// Facial mood per reply. Set "mood" on an intent in brain.json to choose it
// (calm | stern | angry | menace | sad | surprised). No "mood" -> taken from its "style".
const MOOD_BY_STYLE = { calm: 'calm', confident: 'stern', emphasis: 'angry' };
// Default mood per reply id (edit freely). Priority: "mood" in brain.json > this list > style.
const MOOD_BY_ID = {
  hi: 'stern', how_are_you: 'menace', age: 'angry', thanks: 'calm', name: 'stern', who: 'menace',
  what_is_book: 'stern', chapters: 'calm', languages: 'calm', how_to_buy: 'stern', start_order: 'calm',
  need_account: 'stern', price: 'surprised', after_order: 'calm', one_order: 'stern', pay_methods: 'stern',
  pay_vodafone: 'calm', pay_binance: 'calm', pay_giftcard: 'calm', payment_confirm: 'stern',
  login_how: 'calm', register: 'calm', password_rules: 'angry', forgot_password: 'sad', google_problem: 'sad',
  admin_speech: 'calm',
};
const moodOf = (o) => (o && (o.mood || MOOD_BY_ID[o.id] || MOOD_BY_STYLE[o.style])) || 'calm';

export const prompts = (lang) => ({
  prompt: brain.options_prompt[lang],
  listening: brain.listening[lang],
});

// Category buttons: label + order come from brain.groups (add a group there, nothing else to change).
export function groupInfo(id, lang) {
  const list = brain.groups || [];
  const idx = list.findIndex(g => g.id === id);
  const g = idx >= 0 ? list[idx] : null;
  return { label: (g && g[lang]) || id, order: idx >= 0 ? idx : 999 };
}

// Welcome intro: { url, text } or null when the file is not there.
export function welcomeFor(manifest, lang) {
  const url = manifest && manifest.welcome && manifest.welcome[lang];
  return url ? { url, text: brain.welcome.text[lang], mood: brain.welcome.mood || 'menace' } : null;
}

// Intents that have a clip in this language, in the order of brain.chips_order.
export function availableIntents(manifest, lang) {
  const have = new Set((manifest && manifest[lang]) || []);
  const byId = new Map(brain.intents.map(i => [i.id, i]));
  const order = [...(brain.chips_order || []), ...brain.intents.map(i => i.id)];
  const seen = new Set();
  const out = [];
  for (const id of order) {
    const it = byId.get(id);
    if (!it || seen.has(id) || !have.has(id)) continue;
    seen.add(id);
    const ext = (manifest.ext && manifest.ext[`${id}.${lang}`]) || 'mp3';
    out.push({ id, group: it.group, adminOnly: !!it.adminOnly, mood: moodOf(it), chip: it.chip[lang], answer: it.answer[lang], url: `${CLIPS}${id}.${lang}.${ext}` });
  }
  return out;
}

// Every speech written in brain.json (plus the welcome intro), recorded or not. url = null when there is no clip yet.
export function allSpeeches(manifest, lang) {
  const playable = new Map(availableIntents(manifest || {}, lang).map(i => [i.id, i]));
  const order = [...(brain.chips_order || []), ...brain.intents.map(i => i.id)];
  const byId = new Map(brain.intents.map(i => [i.id, i]));
  const list = [...new Set(order)].map(id => byId.get(id)).filter(Boolean).map(it => ({
    id: it.id, group: it.group || 'Other', adminOnly: !!it.adminOnly, mood: moodOf(it),
    chip: it.chip[lang], answer: it.answer[lang], url: playable.get(it.id)?.url || null,
  }));
  const w = welcomeFor(manifest, lang);
  return { welcome: { id: 'welcome', mood: w?.mood || brain.welcome.mood || 'menace', answer: brain.welcome.text[lang], url: w?.url || null }, list };
}

// Do regular users see this reply? `show` = { id: true|false } saved by the admin; no entry = default (hidden only if adminOnly).
export const shownToUsers = (item, show) => {
  const v = show && show[item.id];
  return typeof v === 'boolean' ? v : !item.adminOnly;
};

// Typed / spoken text -> intent id (uses the keywords in brain.json). Ready for a search box or mic input.
const norm = (s) => String(s).toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي')
  .replace(/[^\w\s\u0600-\u06FF]/g, ' ').split(/\s+/).filter(Boolean).join(' ');

export function matchIntent(text, lang) {
  const q = ` ${norm(text)} `;
  let best = null, bestLen = 0;
  for (const it of brain.intents) {
    for (const k of (it.keywords[lang] || [])) {
      const nk = norm(k);
      if (nk && q.includes(` ${nk} `) && nk.length > bestLen) { best = it.id; bestLen = nk.length; }
    }
  }
  return best;
}
