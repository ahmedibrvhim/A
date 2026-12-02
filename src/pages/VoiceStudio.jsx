import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import brain from '../skull/brain.json';
import './voice-studio.css';

const STYLES = ['calm', 'confident', 'emphasis'];
const LANGS = ['en', 'ar'];
const LS = 'skullStudio';

// ---- every clip the site can play, from brain.json --------------------------------------------
const pick = (o) => ({ en: o?.speak?.en || o?.en || '', ar: o?.speak?.ar || o?.ar || '' });
const BASE = [
  ...brain.intents.map((i) => ({ id: i.id, label: i.chip?.en || i.id, group: i.group, style: i.style || 'calm', text: pick(i), src: i })),
  ...Object.values(brain.pages || {}).map((p) => ({ id: p.id, label: p.id, group: 'Pages', style: p.style || 'calm', text: pick(p), src: p })),
  brain.fallback && { id: brain.fallback.id, label: 'Fallback', group: 'Pages', style: 'calm', text: pick(brain.fallback), src: brain.fallback },
  { id: 'welcome', label: 'Welcome intro', group: 'Welcome', style: 'calm', text: pick(brain.welcome), src: brain.welcome },
].filter(Boolean);

const keyOf = (id, lang) => `${id}.${lang}`;
const fileOf = (id, lang) => (id === 'welcome' ? (lang === 'en' ? 'welcEn.mp3' : 'welcAr.mp3') : `${id}.${lang}.mp3`);

// ---- tiny store-only ZIP builder (no dependency) -----------------------------------------------
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint32(14, crc, true); h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true);
    parts.push(h.buffer, name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c.buffer, name); off += 30 + name.length + f.data.length;
  }
  const csize = central.reduce((n, p) => n + (p.byteLength ?? p.length), 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}
// ---- long speech: split text into short pieces, join generated pieces into one WAV --------------
function splitText(text, lang) {
  const max = lang === 'ar' ? 150 : 200;                      // XTTS is happiest under ~166 (ar) / ~250 (en) characters
  const sents = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟…])\s+/).filter(Boolean);
  const out = [];
  for (const t of sents) {
    const last = out[out.length - 1];
    if (last && (last + ' ' + t).length <= max) out[out.length - 1] = last + ' ' + t; else out.push(t);
  }
  return out;
}
async function joinAudio(blobs, gapMs) {
  const SR = 24000, ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
  const parts = [];
  for (const b of blobs) {
    const buf = await ctx.decodeAudioData(await b.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels; }
    parts.push(mono);
  }
  ctx.close();
  const gap = Math.round((SR * gapMs) / 1000), total = parts.reduce((n, a) => n + a.length, 0) + gap * (parts.length - 1);
  const pcm = new Int16Array(total); let o = 0;
  parts.forEach((a, k) => { for (let i = 0; i < a.length; i++) pcm[o++] = Math.max(-1, Math.min(1, a[i])) * 32767; if (k < parts.length - 1) o += gap; });
  const h = new DataView(new ArrayBuffer(44)), w = (i, str) => [...str].forEach((ch, j) => h.setUint8(i + j, ch.charCodeAt(0)));
  w(0, 'RIFF'); h.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, SR, true); h.setUint32(28, SR * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, pcm.length * 2, true);
  return new Blob([h.buffer, pcm.buffer], { type: 'audio/wav' });
}
const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };

export default function VoiceStudio() {
  const { user, ready, signOut } = useAuth();
  const saved = useMemo(() => { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } }, []);
  const [server, setServer] = useState(saved.server || '');
  const [apiKey, setApiKey] = useState(saved.apiKey || '');
  const [health, setHealth] = useState('');
  const [manifest, setManifest] = useState(null);
  const [custom, setCustom] = useState([]);
  const [edits, setEdits] = useState({});     // key -> edited text
  const [styles, setStyles] = useState({});   // key -> style override
  const [gens, setGens] = useState({});       // key -> { url, blob, status, text }
  const [busy, setBusy] = useState({});
  const [errs, setErrs] = useState({});
  const [filter, setFilter] = useState({ group: 'all', lang: 'all', q: '', missing: false });
  const [form, setForm] = useState({ id: '', lang: 'en', style: 'calm', text: '' });
  const [dir, setDir] = useState(null);       // folder handle (public/voice/clips) for direct saving
  const [prog, setProg] = useState(null);       // { done, total } while a batch runs
  const [sp, setSp] = useState({ id: '', lang: 'en', style: 'calm', gap: 350, text: '' });
  const [chunks, setChunks] = useState([]);      // [{ text, blob?, url?, busy?, err? }]
  const [joined, setJoined] = useState(null);    // { blob, url, saved? }
  const [spMsg, setSpMsg] = useState('');
  const stop = useRef(false);
  const canPickDir = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  useEffect(() => { localStorage.setItem(LS, JSON.stringify({ server, apiKey })); }, [server, apiKey]);
  const loadManifest = () => fetch('/voice/clips/manifest.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).then(setManifest).catch(() => setManifest({}));
  useEffect(() => { loadManifest(); }, []);

  if (!ready) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!ADMIN_EMAILS.includes((user.email || '').toLowerCase())) return <Navigate to="/" replace />;

  const base = (server.match(/https?:\/\/[^\s'"\[\],]+/)?.[0] || '').replace(/\/+$/, '');
  const hdr = { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1', ...(apiKey ? { 'x-api-key': apiKey } : {}) };
  const items = [...BASE, ...custom];
  const rows = items.flatMap((it) => LANGS.filter((l) => it.text[l]).map((l) => ({ it, lang: l, key: keyOf(it.id, l) })));
  const siteUrl = (it, l) => {
    if (!manifest) return null;
    if (it.id === 'welcome') return manifest.welcome?.[l] || null;
    const ext = manifest.ext?.[keyOf(it.id, l)];
    return ext ? `/voice/clips/${it.id}.${l}.${ext}` : null;
  };
  const textOf = (r) => edits[r.key] ?? r.it.text[r.lang];
  const styleOf = (r) => styles[r.key] || r.it.style;

  const test = async () => {
    setHealth('checking…');
    try { const r = await fetch(`${base}/health`, { headers: hdr }); const j = await r.json(); setHealth(r.ok ? `online (${j.device})` : r.status === 401 ? 'online, but wrong API key' : `error ${r.status}`); }
    catch { setHealth('cannot reach server (is Colab running? URL right? ALLOW_ORIGINS?)'); }
  };

  // Returns { ok, fatal }. Retries timeouts / 5xx (free tunnels hiccup); a wrong key or unreachable server is fatal for a batch.
  const generate = async (r, tries = 3) => {
    setBusy((b) => ({ ...b, [r.key]: 1 })); setErrs((e) => ({ ...e, [r.key]: '' }));
    let err = null, fatal = false;
    for (let n = 1; n <= tries; n++) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 150000);
      try {
        const res = await fetch(`${base}/speak`, { method: 'POST', headers: hdr, body: JSON.stringify({ text: textOf(r), lang: r.lang, style: styleOf(r) }), signal: ctl.signal });
        if (res.status === 401) { fatal = true; throw new Error('Wrong API key'); }
        if (!res.ok) throw new Error(`Server error ${res.status}: ${(await res.text()).slice(0, 120)}`);
        const blob = await res.blob();
        if (/html|json|text/.test(blob.type) || blob.size < 800) throw new Error('Server did not return audio');
        setGens((g) => { if (g[r.key]) URL.revokeObjectURL(g[r.key].url); return { ...g, [r.key]: { url: URL.createObjectURL(blob), blob, status: 'new', text: textOf(r) } }; });
        err = null; break;
      } catch (e) {
        err = e.name === 'AbortError' ? new Error('Timed out after 150 s') : e instanceof TypeError ? new Error('Cannot reach server (tunnel down, or CORS: start the server with ALLOW_ORIGINS)') : e;
        if (fatal) break;
        if (e instanceof TypeError && n >= 2) { fatal = true; break; }
      } finally { clearTimeout(timer); }
    }
    if (err) setErrs((x) => ({ ...x, [r.key]: err.message || 'Failed' }));
    setBusy((b) => ({ ...b, [r.key]: 0 }));
    return { ok: !err, fatal };
  };

  const generateAll = async (list) => {
    stop.current = false; setProg({ done: 0, total: list.length });
    for (let i = 0; i < list.length; i++) {
      if (stop.current) break;
      const res = await generate(list[i]);
      setProg({ done: i + 1, total: list.length });
      if (res.fatal) break;
    }
    setProg(null);
  };

  const addCustom = () => {
    const id = form.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_'), text = form.text.trim();
    if (!id || !text) return;
    if (items.some((i) => i.id === id && i.text[form.lang])) { alert('That id already exists for this language.'); return; }
    const it = { id, label: id, group: 'Custom', style: form.style, text: { en: '', ar: '', [form.lang]: text } };
    setCustom((c) => [...c, it]);
    setForm((f) => ({ ...f, id: '', text: '' }));
    generate({ it, lang: form.lang, key: keyOf(id, form.lang) });
  };

  const setStatus = (key, status) => setGens((g) => ({ ...g, [key]: { ...g[key], status } }));
  const pickDir = async () => { try { setDir(await window.showDirectoryPicker({ mode: 'readwrite' })); } catch { /* cancelled */ } };
  const saveOne = async (r, g) => {
    try {
      const w = await (await dir.getFileHandle(fileOf(r.it.id, r.lang), { create: true })).createWritable();
      await w.write(g.blob); await w.close();
      setGens((x) => ({ ...x, [r.key]: { ...x[r.key], saved: true } }));
      setTimeout(loadManifest, 1500);                       // dev server rebuilds manifest.json when a file appears
    } catch (e) { setErrs((x) => ({ ...x, [r.key]: `Could not save to folder: ${e.message}` })); }
  };
  const approve = async (r) => { const g = gens[r.key]; if (!g) return; setStatus(r.key, 'approved'); if (dir) await saveOne(r, g); };
  const approveAllNew = async () => { for (const r of rows) if (gens[r.key]?.status === 'new') await approve(r); };
  const zipOf = async (only) => {
    const files = [];
    for (const r of rows) { const g = gens[r.key]; if (g && (only ? g.status === 'approved' : g.status !== 'rejected')) files.push({ name: fileOf(r.it.id, r.lang), data: new Uint8Array(await g.blob.arrayBuffer()) }); }
    if (!files.length) return alert('Nothing to download yet.');
    save(makeZip(files), 'skull-clips.zip');
  };
  // ---- speech builder ----
  const speakBlob = async (text, lang, style, tries = 3) => {
    let err;
    for (let n = 1; n <= tries; n++) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 150000);
      try {
        const res = await fetch(`${base}/speak`, { method: 'POST', headers: hdr, body: JSON.stringify({ text, lang, style }), signal: ctl.signal });
        if (res.status === 401) throw new Error('Wrong API key');
        if (!res.ok) throw new Error(`Server error ${res.status}`);
        const blob = await res.blob();
        if (/html|json|text/.test(blob.type) || blob.size < 800) throw new Error('Server did not return audio');
        return blob;
      } catch (e) { err = e.name === 'AbortError' ? new Error('Timed out') : e instanceof TypeError ? new Error('Cannot reach server') : e; if (err.message === 'Wrong API key') break; }
      finally { clearTimeout(timer); }
    }
    throw err;
  };
  const patchChunk = (i, patch) => setChunks((c) => c.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const prepareSpeech = () => { setChunks(splitText(sp.text, sp.lang).map((text) => ({ text }))); setJoined(null); setSpMsg(''); };
  const genChunk = async (i, list = chunks) => {
    patchChunk(i, { busy: true, err: '' });
    try { const blob = await speakBlob(list[i].text, sp.lang, sp.style); patchChunk(i, { blob, url: URL.createObjectURL(blob), busy: false }); setJoined(null); return true; }
    catch (e) { patchChunk(i, { busy: false, err: e.message }); return false; }
  };
  const genAllChunks = async () => {
    stop.current = false; const list = chunks;
    for (let i = 0; i < list.length; i++) { if (stop.current) break; if (list[i].blob) continue; if (!(await genChunk(i, list))) break; }
  };
  const joinSpeech = async () => {
    setSpMsg('Joining…');
    try { const blob = await joinAudio(chunks.map((c) => c.blob), sp.gap); setJoined({ blob, url: URL.createObjectURL(blob) }); setSpMsg(''); }
    catch (e) { setSpMsg(`Could not join: ${e.message}`); }
  };
  const speechName = () => `${sp.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'speech'}.${sp.lang}.wav`;
  const saveSpeech = async () => {
    if (!dir) return save(joined.blob, speechName());
    try { const w = await (await dir.getFileHandle(speechName(), { create: true })).createWritable(); await w.write(joined.blob); await w.close(); setJoined((j) => ({ ...j, saved: true })); setTimeout(loadManifest, 1500); }
    catch (e) { setSpMsg(`Could not save to folder: ${e.message}`); }
  };

  const downloadBrain = () => {
    const b = JSON.parse(JSON.stringify(brain));
    const apply = (o, l, t) => { o.speak = { en: o.en, ar: o.ar, ...(o.speak || {}), [l]: t }; };
    for (const r of rows) { const t = edits[r.key]; if (t == null || r.it.group === 'Custom') continue;
      const tgt = r.it.id === 'welcome' ? b.welcome : r.it.id === b.fallback?.id ? b.fallback : b.intents.find((i) => i.id === r.it.id) || Object.values(b.pages).find((p) => p.id === r.it.id);
      if (tgt) apply(tgt, r.lang, t); }
    save(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }), 'brain.json');
  };

  const groups = ['all', ...new Set(items.map((i) => i.group))];
  const shown = rows.filter((r) => (filter.group === 'all' || r.it.group === filter.group) && (filter.lang === 'all' || r.lang === filter.lang)
    && (!filter.missing || !siteUrl(r.it, r.lang)) && (!filter.q || `${r.it.id} ${r.it.label} ${textOf(r)}`.toLowerCase().includes(filter.q.toLowerCase())));
  const newCount = Object.values(gens).filter((g) => g.status !== 'rejected').length;
  const approvedCount = Object.values(gens).filter((g) => g.status === 'approved').length;
  const editCount = Object.keys(edits).length;
  const missing = rows.filter((r) => manifest && !siteUrl(r.it, r.lang) && (!gens[r.key] || gens[r.key].status === 'rejected'));
  const pendingCount = Object.values(gens).filter((g) => g.status === 'new').length;

  return (
    <div className="vs">
      <div className="vs-top">
        <h1>💀 Mr. Skull — Voice Studio</h1>
        <div className="vs-row"><span className="vs-muted">{user.email}</span><button onClick={signOut}>Sign out</button></div>
      </div>

      <div className="vs-card">
        <h2>Colab server</h2>
        <div className="vs-row">
          <input className="grow" placeholder="https://xxxx.trycloudflare.com" value={server} onChange={(e) => setServer(e.target.value)} />
          <input placeholder="API key (if set)" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <button className="pri" onClick={test} disabled={!base}>Test</button>
          {health && <span className={health.startsWith('online') ? 'vs-badge g' : 'vs-err'}>{health}</span>}
        </div>
        <p className="vs-muted" style={{ margin: '8px 0 0' }}>Colab gives a new URL every session — paste it here (the API key is the API_KEY the server was started with). Generated clips live in this tab only: save them to the folder (below) or download the ZIP before closing.</p>
      </div>

      <div className="vs-card">
        <h2>New prompt → new clip</h2>
        <div className="vs-row" style={{ marginBottom: 8 }}>
          <input placeholder="clip id (e.g. refund_info)" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} />
          <select value={form.lang} onChange={(e) => setForm({ ...form, lang: e.target.value })}><option value="en">English</option><option value="ar">Arabic</option></select>
          <select value={form.style} onChange={(e) => setForm({ ...form, style: e.target.value })}>{STYLES.map((s) => <option key={s}>{s}</option>)}</select>
          <span className="vs-muted">{form.text.length}/500</span>
        </div>
        <textarea maxLength={500} dir={form.lang === 'ar' ? 'rtl' : 'ltr'} placeholder="What should Mr. Skull say?" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
        <div className="vs-row" style={{ marginTop: 8 }}><button className="pri" disabled={!base || !form.id.trim() || !form.text.trim()} onClick={addCustom}>Generate</button></div>
      </div>

      <div className="vs-card">
        <h2>Speech builder — one long clip from small clips</h2>
        <p className="vs-muted" style={{ margin: '0 0 8px' }}>Write the whole speech. It is cut into short pieces (so the voice stays clean), each piece is generated, you fix any bad piece, then all pieces are joined into one file.</p>
        <div className="vs-row" style={{ marginBottom: 8 }}>
          <input placeholder="clip id (e.g. skull_speech)" value={sp.id} onChange={(e) => setSp({ ...sp, id: e.target.value })} />
          <select value={sp.lang} onChange={(e) => setSp({ ...sp, lang: e.target.value })}><option value="en">English</option><option value="ar">Arabic</option></select>
          <select value={sp.style} onChange={(e) => setSp({ ...sp, style: e.target.value })}>{STYLES.map((x) => <option key={x}>{x}</option>)}</select>
          <label className="vs-muted">pause between pieces <input type="number" min="0" max="2000" step="50" style={{ width: 70 }} value={sp.gap} onChange={(e) => setSp({ ...sp, gap: +e.target.value || 0 })} /> ms</label>
        </div>
        <textarea style={{ minHeight: 120 }} dir={sp.lang === 'ar' ? 'rtl' : 'ltr'} placeholder="Paste the full speech here…" value={sp.text} onChange={(e) => setSp({ ...sp, text: e.target.value })} />
        <div className="vs-row" style={{ marginTop: 8 }}>
          <button disabled={!sp.text.trim()} onClick={prepareSpeech}>1. Split into pieces</button>
          <button className="pri" disabled={!base || !chunks.length} onClick={genAllChunks}>2. Generate all pieces</button>
          <button onClick={() => { stop.current = true; }}>Stop</button>
          <button className="pri" disabled={!chunks.length || chunks.some((c) => !c.blob)} onClick={joinSpeech}>3. Join into one clip</button>
          {spMsg && <span className="vs-muted">{spMsg}</span>}
        </div>
        {chunks.map((c, i) => (
          <div className="vs-item" key={i}>
            <div className="vs-head"><b>Piece {i + 1}/{chunks.length}</b><span className="vs-muted">{c.text.length} chars</span>{c.blob && <span className="vs-badge g">ready</span>}</div>
            <textarea dir={sp.lang === 'ar' ? 'rtl' : 'ltr'} value={c.text} onChange={(e) => { if (c.url) URL.revokeObjectURL(c.url); patchChunk(i, { text: e.target.value, blob: null, url: null }); setJoined(null); }} />
            <div className="vs-row" style={{ marginTop: 6 }}>
              <button disabled={!base || c.busy} onClick={() => genChunk(i)}>{c.busy ? 'Generating…' : c.blob ? 'Regenerate' : 'Generate'}</button>
              {c.url && <audio controls src={c.url} />}
              {c.err && <span className="vs-err">{c.err}</span>}
            </div>
          </div>
        ))}
        {joined && (
          <div className="vs-item">
            <div className="vs-head"><b>Joined clip</b><span className="vs-muted">{speechName()}</span>{joined.saved && <span className="vs-badge g">saved to folder</span>}</div>
            <div className="vs-row"><audio controls src={joined.url} /><button className="ok" onClick={saveSpeech}>{dir ? 'Save to folder' : 'Download'}</button></div>
          </div>
        )}
      </div>

      <div className="vs-card">
        <div className="vs-row" style={{ marginBottom: 10 }}>
          <select value={filter.group} onChange={(e) => setFilter({ ...filter, group: e.target.value })}>{groups.map((g) => <option key={g}>{g}</option>)}</select>
          <select value={filter.lang} onChange={(e) => setFilter({ ...filter, lang: e.target.value })}><option value="all">EN + AR</option><option value="en">EN</option><option value="ar">AR</option></select>
          <input className="grow" placeholder="Search…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          <label><input type="checkbox" checked={filter.missing} onChange={(e) => setFilter({ ...filter, missing: e.target.checked })} /> only missing on site</label>
        </div>
        <div className="vs-row" style={{ marginBottom: 6 }}>
          <button className="pri" disabled={!base || !!prog || !missing.length} onClick={() => generateAll(missing)}>Generate all missing on site ({missing.length})</button>
          <button disabled={!base || !!prog} onClick={() => generateAll(shown.filter((r) => !gens[r.key] && !busy[r.key]))}>Generate all shown (not yet generated)</button>
          <button onClick={() => { stop.current = true; }} disabled={!prog}>Stop</button>
          {prog && <span className="vs-badge y">{prog.done}/{prog.total}</span>}
          <button disabled={!approvedCount} onClick={() => zipOf(true)}>ZIP approved ({approvedCount})</button>
          <button disabled={!newCount} onClick={() => zipOf(false)}>ZIP all new ({newCount})</button>
          <button disabled={!editCount} onClick={downloadBrain}>brain.json with edits ({editCount})</button>
        </div>
        <div className="vs-row" style={{ marginBottom: 6 }}>
          {canPickDir
            ? <button onClick={pickDir}>{dir ? `📁 Saving to “${dir.name}”` : '📁 Pick public/voice/clips folder'}</button>
            : <span className="vs-muted">Direct folder saving needs Chrome / Edge (use the ZIP here).</span>}
          <button disabled={!pendingCount} onClick={approveAllNew}>{dir ? `Approve + save all new (${pendingCount})` : `Approve all new (${pendingCount})`}</button>
          {dir && dir.name !== 'clips' && <span className="vs-err">Folder is “{dir.name}” — pick the one named “clips”.</span>}
        </div>
        <p className="vs-muted" style={{ margin: '0 0 6px' }}>With a folder picked, Approve writes the mp3 straight into it. Otherwise put the downloaded mp3s in <code>public/voice/clips</code> (the manifest rebuilds on <code>npm run dev / build</code>). Replace <code>src/skull/brain.json</code> if you edited texts.</p>

        {shown.length === 0 && <p className="vs-muted">No clips match.</p>}
        {shown.map((r) => {
          const g = gens[r.key], cur = siteUrl(r.it, r.lang), edited = edits[r.key] != null;
          return (
            <div className="vs-item" key={r.key}>
              <div className="vs-head">
                <b>{r.it.label}</b><span className="vs-muted">{r.key}</span><span className="vs-badge">{r.lang.toUpperCase()}</span><span className="vs-badge">{r.it.group}</span>
                <span className={`vs-badge ${cur ? 'g' : 'y'}`}>{cur ? 'on site' : 'missing'}</span>
                {g && <span className={`vs-badge ${g.status === 'approved' ? 'g' : g.status === 'rejected' ? 'r' : ''}`}>{g.status}</span>}
                {g?.saved && <span className="vs-badge g">saved to folder</span>}
                {g && g.text !== textOf(r) && <span className="vs-badge y">text changed since generation</span>}
              </div>
              <textarea dir={r.lang === 'ar' ? 'rtl' : 'ltr'} maxLength={500} value={textOf(r)} onChange={(e) => setEdits({ ...edits, [r.key]: e.target.value })} />
              <div className="vs-row" style={{ marginTop: 6 }}>
                <select value={styleOf(r)} onChange={(e) => setStyles({ ...styles, [r.key]: e.target.value })}>{STYLES.map((s) => <option key={s}>{s}</option>)}</select>
                <button className="pri" disabled={!base || busy[r.key]} onClick={() => generate(r)}>{busy[r.key] ? 'Generating…' : g ? 'Regenerate' : 'Generate'}</button>
                {edited && <button onClick={() => setEdits(({ [r.key]: _, ...rest }) => rest)}>Reset text</button>}
                {g && <>
                  <button className="ok" onClick={() => approve(r)}>{dir ? 'Approve + save' : 'Approve'}</button>
                  <button className="bad" onClick={() => setStatus(r.key, 'rejected')}>Reject</button>
                  <button onClick={() => save(g.blob, fileOf(r.it.id, r.lang))}>Download</button>
                </>}
              </div>
              {errs[r.key] && <div className="vs-err">{errs[r.key]}</div>}
              {(g || cur) && (
                <div className="vs-audio">
                  {g && <div><small>New</small><audio controls src={g.url} /></div>}
                  {cur && <div><small>Current on site</small><audio controls preload="none" src={cur} /></div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
