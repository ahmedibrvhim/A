import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import JSZip from 'jszip';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_EMAILS } from '../firebase.js';
import baseBrain from '../skull/brain.json';
import { compile } from '../skull/engine.js';
import { STARTER } from '../skull/starter.js';
import { WELCOME } from '../skull/welcome.js';

/*
  Skull Lab (admin only, /skull-lab): train Mr. Skull's categories and record his voice for each one.
  Draft brain lives in localStorage, recordings in IndexedDB. "Export ZIP" gives brain.json + clips/ ready to drop into the project.
*/
const GROUPS = ['Greetings', 'Identity', 'Manners', 'Navigation', 'Other'];
const LANGS = [['en', 'English'], ['ar', 'العربية']];
const BKEY = 'skullLabBrain2';

const idb = () => new Promise((res, rej) => { const r = indexedDB.open('skullLab', 1); r.onupgradeneeded = () => r.result.createObjectStore('clips'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const tx = async (mode, fn) => { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('clips', mode); const out = fn(t.objectStore('clips')); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); };
const extOf = (mime) => (/ogg/.test(mime) ? 'ogg' : /mp4|aac|m4a/.test(mime) ? 'm4a' : /mpeg|mp3/.test(mime) ? 'mp3' : /wav/.test(mime) ? 'wav' : 'webm');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'category';
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export default function SkullLab() {
  const { user, ready } = useAuth();
  const isAdmin = !!user && ADMIN_EMAILS.includes((user.email || '').toLowerCase());
  const [brain, setBrain] = useState(() => { try { return JSON.parse(localStorage.getItem(BKEY)) || baseBrain; } catch (e) { return baseBrain; } });
  const [sel, setSel] = useState(brain.intents[0] ? brain.intents[0].id : null);
  const [clips, setClips] = useState({});            // "id.lang" -> { blob, ext, url }
  const [rec, setRec] = useState(null);              // "id.lang" currently recording
  const [level, setLevel] = useState(0);
  const [phrase, setPhrase] = useState('');
  const [misses, setMisses] = useState([]);
  const [msg, setMsg] = useState('');
  const mr = useRef(null);

  useEffect(() => { localStorage.setItem(BKEY, JSON.stringify(brain)); }, [brain]);
  useEffect(() => {
    (async () => {
      const db = await idb(); const st = db.transaction('clips').objectStore('clips');
      const keys = await new Promise((r) => { const q = st.getAllKeys(); q.onsuccess = () => r(q.result); });
      const out = {};
      for (const k of keys) { const v = await new Promise((r) => { const q = st.get(k); q.onsuccess = () => r(q.result); }); if (v) out[k] = { ...v, url: URL.createObjectURL(v.blob) }; }
      setClips(out);
    })().catch(() => {});
    setMisses(window.skullMisses ? window.skullMisses() : []);
  }, []);

  const engine = useMemo(() => compile(brain), [brain]);
  const cur = brain.intents.find((i) => i.id === sel) || null;
  const ranked = useMemo(() => (phrase.trim() ? engine.rank(phrase).slice(0, 3) : []), [engine, phrase]);
  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };

  const patch = (id, fn) => setBrain((b) => ({ ...b, intents: b.intents.map((i) => (i.id === id ? fn(i) : i)) }));
  const addCat = () => {
    const name = window.prompt('Category name (e.g. "How are you")'); if (!name) return;
    let id = slug(name); while (brain.intents.some((i) => i.id === id)) id += '_2';
    const it = { id, group: 'Other', chip: { en: name, ar: '' }, keywords: { en: [name.toLowerCase()], ar: [] }, answer: { en: '', ar: '' } };
    setBrain((b) => ({ ...b, intents: [...b.intents, it], chips_order: [...(b.chips_order || []), id] })); setSel(id);
  };
  const delCat = async (id) => {
    if (!window.confirm('Delete this category and its recordings?')) return;
    for (const [l] of LANGS) await tx('readwrite', (s) => s.delete(`${id}.${l}`)).catch(() => {});
    setClips((c) => { const n = { ...c }; LANGS.forEach(([l]) => delete n[`${id}.${l}`]); return n; });
    setBrain((b) => ({ ...b, intents: b.intents.filter((i) => i.id !== id), chips_order: (b.chips_order || []).filter((x) => x !== id) }));
    setSel(brain.intents.find((i) => i.id !== id)?.id || null);
  };

  const saveClip = async (key, blob, mime) => {
    const v = { blob, ext: extOf(mime || blob.type) };
    await tx('readwrite', (s) => s.put(v, key));
    setClips((c) => ({ ...c, [key]: { ...v, url: URL.createObjectURL(blob) } }));
  };
  const delClip = async (key) => { await tx('readwrite', (s) => s.delete(key)); setClips((c) => { const n = { ...c }; delete n[key]; return n; }); };

  const startRec = async (key) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
      const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC(), an = ctx.createAnalyser(); an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize); let raf = 0;
      const tick = () => { an.getByteTimeDomainData(buf); let s = 0; for (const b of buf) s += ((b - 128) / 128) ** 2; setLevel(Math.min(1, Math.sqrt(s / buf.length) * 5)); raf = requestAnimationFrame(tick); };
      tick();
      const r = new MediaRecorder(stream), chunks = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ctx.close(); setLevel(0); setRec(null); await saveClip(key, new Blob(chunks, { type: r.mimeType }), r.mimeType); flash('Recording saved'); };
      mr.current = r; r.start(); setRec(key);
    } catch (e) { flash('Microphone blocked: allow it in the browser address bar.'); }
  };
  const stopRec = () => mr.current && mr.current.state !== 'inactive' && mr.current.stop();

  const exportZip = async () => {
    const z = new JSZip(), m = { en: [], ar: [], ext: {} };
    z.file('brain.json', JSON.stringify({ ...brain, chips_order: brain.intents.filter((i) => i.chip).map((i) => i.id) }, null, 1));
    for (const [k, v] of Object.entries(clips)) {
      const [id, l] = k.split('.');
      if (id === 'welcome') { z.file(`voice/${WELCOME.file[l]}.${v.ext}`, v.blob); m.ext[k] = v.ext; continue; }   // welcome clip -> public/voice/welcEn.* / welcAr.*
      if (!brain.intents.some((i) => i.id === id)) continue;
      z.file(`voice/clips/${k}.${v.ext}`, v.blob); m[l].push(id); m.ext[k] = v.ext;
    }
    z.file('voice/clips/manifest.json', JSON.stringify(m));
    z.file('README.txt', 'brain.json -> src/skull/brain.json\nvoice/clips/* -> public/voice/clips/ (replace the folder)\nvoice/welcEn.* and voice/welcAr.* -> public/voice/ (the welcome clips)\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(await z.generateAsync({ type: 'blob' })); a.download = 'skull-brain.zip'; a.click();
  };
  const reset = () => { if (window.confirm('Reset the draft to the project brain.json? Recordings are kept.')) { setBrain(baseBrain); setSel(baseBrain.intents[0]?.id || null); } };
  const assign = (text, id) => {
    if (!id) return;
    const l = /[\u0600-\u06FF]/.test(text) ? 'ar' : 'en';
    patch(id, (i) => ({ ...i, keywords: { ...i.keywords, [l]: [...new Set([...(i.keywords[l] || []), text.toLowerCase()])] } }));
    const rest = misses.filter((x) => x.text !== text); setMisses(rest); localStorage.setItem('skullMisses', JSON.stringify(rest)); flash('Phrase added to the category');
  };

  if (!ready || !user) return <div className="page-loading"><span className="spinner big" /></div>;
  if (!isAdmin) return <section className="section"><div className="container center-col"><h1>Admins only</h1><Link to="/" className="btn btn-primary">Home</Link></div></section>;

  const done = (i) => LANGS.filter(([l]) => clips[`${i.id}.${l}`]).length;
  const total = brain.intents.length * 2, have = Object.keys(clips).filter((k) => brain.intents.some((i) => k.startsWith(i.id + '.'))).length;

  return (
    <section className="section lab">
      <div className="container">
        <header className="lab-head">
          <div><h1>Skull Lab</h1><p className="muted">Train categories, record his voice, export. {have}/{total} recordings · {brain.intents.length} categories</p></div>
          <div className="lab-actions">
            <button className="btn btn-ghost btn-sm" onClick={reset}>Reset draft</button>
            <button className="btn btn-primary" onClick={exportZip}>Export ZIP</button>
          </div>
        </header>
        <div className="lab-bar"><span style={{ width: (total ? (have / total) * 100 : 0) + '%' }} /></div>
        {msg && <div className="lab-toast">{msg}</div>}

        <div className="card lab-card">
          <h3>Welcome clip</h3>
          <p className="muted">Plays once per visit, the first time someone taps the skull. He is the servant of Mr. Skull, called {WELCOME.name.en}. Record it here or upload the mp3 from the Colab notebook, then press Export ZIP.</p>
          {LANGS.map(([l, name]) => {
            const key = `welcome.${l}`, c = clips[key];
            return (
              <div className="lab-lang" key={l} dir={l === 'ar' ? 'rtl' : 'ltr'}>
                <h3>{name}</h3>
                <p className="muted">{WELCOME.text[l]}</p>
                <div className="lab-rec" dir="ltr">
                  {rec === key ? <><button className="btn btn-primary btn-sm is-rec" onClick={stopRec}>■ Stop</button><span className="lab-meter"><i style={{ width: level * 100 + '%' }} /></span></>
                    : <button className="btn btn-primary btn-sm" disabled={!!rec} onClick={() => startRec(key)}>● Record</button>}
                  <label className="btn btn-ghost btn-sm">Upload<input type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files[0]; if (f) saveClip(key, f, f.type).then(() => flash('Uploaded')); e.target.value = ''; }} /></label>
                  {c && <><audio controls src={c.url} /><button className="btn btn-ghost btn-sm" onClick={() => delClip(key)}>Delete</button><span className="muted">.{c.ext}</span></>}
                  {!c && <span className="muted">No recording yet</span>}
                </div>
              </div>
            );
          })}
        </div>

        <div className="lab-grid">
          <aside className="lab-list">
            {GROUPS.map((g) => {
              const items = brain.intents.filter((i) => (i.group || 'Other') === g); if (!items.length) return null;
              return <div key={g}><h4>{g}</h4>{items.map((i) => (
                <button key={i.id} className={'lab-item' + (i.id === sel ? ' on' : '')} onClick={() => setSel(i.id)}>
                  <span>{(i.chip && i.chip.en) || i.id}</span>
                  <span className="lab-dots">{LANGS.map(([l]) => <i key={l} className={clips[`${i.id}.${l}`] ? 'ok' : ''} title={l} />)}</span>
                </button>))}</div>;
            })}
            <button className="btn btn-ghost btn-sm" onClick={addCat}>+ New category</button>
          </aside>

          <div className="lab-main">
            {cur ? (
              <div className="card lab-card" key={cur.id}>
                <div className="lab-row">
                  <label>Group<select value={cur.group || 'Other'} onChange={(e) => patch(cur.id, (i) => ({ ...i, group: e.target.value }))}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></label>
                  <label className="lab-grow">Option button (EN / AR)<span className="lab-pair">
                    <input value={cur.chip?.en || ''} onChange={(e) => patch(cur.id, (i) => ({ ...i, chip: { ...i.chip, en: e.target.value } }))} />
                    <input dir="rtl" value={cur.chip?.ar || ''} onChange={(e) => patch(cur.id, (i) => ({ ...i, chip: { ...i.chip, ar: e.target.value } }))} /></span></label>
                  <button className="btn btn-ghost btn-sm" onClick={() => delCat(cur.id)}>Delete</button>
                </div>
                {LANGS.map(([l, name]) => {
                  const key = `${cur.id}.${l}`, c = clips[key];
                  return (
                    <div className="lab-lang" key={l} dir={l === 'ar' ? 'rtl' : 'ltr'}>
                      <h3>{name}</h3>
                      <label>Training phrases (one per line: what people say)
                        <textarea rows={4} value={(cur.keywords[l] || []).join('\n')} onChange={(e) => patch(cur.id, (i) => ({ ...i, keywords: { ...i.keywords, [l]: lines(e.target.value) } }))} /></label>
                      <label>Answer text (shown, and spoken by the browser if no recording)
                        <textarea rows={2} value={cur.answer[l] || ''} onChange={(e) => patch(cur.id, (i) => ({ ...i, answer: { ...i.answer, [l]: e.target.value } }))} /></label>
                      <div className="lab-rec" dir="ltr">
                        {rec === key ? <><button className="btn btn-primary btn-sm is-rec" onClick={stopRec}>■ Stop</button><span className="lab-meter"><i style={{ width: level * 100 + '%' }} /></span></>
                          : <button className="btn btn-primary btn-sm" disabled={!!rec} onClick={() => startRec(key)}>● Record</button>}
                        <label className="btn btn-ghost btn-sm">Upload<input type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files[0]; if (f) saveClip(key, f, f.type).then(() => flash('Uploaded')); e.target.value = ''; }} /></label>
                        {c && <><audio controls src={c.url} /><button className="btn btn-ghost btn-sm" onClick={() => delClip(key)}>Delete</button><span className="muted">.{c.ext}</span></>}
                        {!c && <span className="muted">No recording yet</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <div className="card lab-card"><p className="muted">The brain is empty. A category only goes live on the site once it has a recording.</p><div className="lab-rec"><button className="btn btn-primary btn-sm" onClick={addCat}>+ New category</button><button className="btn btn-ghost btn-sm" onClick={() => { setBrain((b) => ({ ...b, intents: STARTER, chips_order: STARTER.map((i) => i.id) })); setSel(STARTER[0].id); }}>Add starter set (hi, who, name, thanks, age)</button></div></div>}

            <div className="card lab-card">
              <h3>Test the brain</h3>
              <input className="lab-test" placeholder='Try: "hello", "thank u mortal", "how old are you"' value={phrase} onChange={(e) => setPhrase(e.target.value)} />
              {ranked.map((r, n) => <div key={r.it.id} className={'lab-rank' + (n === 0 && r.score >= 2 ? ' win' : '')}><b>{(r.it.chip && r.it.chip.en) || r.it.id}</b><span>{r.score ? `score ${r.score.toFixed(1)} · matched "${r.by}"` : 'no match'}</span></div>)}
              {phrase.trim() && !(ranked[0] && ranked[0].score >= 2) && <p className="muted">Nothing matches yet: he would say the fallback line.</p>}
            </div>

            {misses.length > 0 && (
              <div className="card lab-card">
                <h3>Unanswered questions ({misses.length})</h3>
                {misses.slice(-12).reverse().map((m) => (
                  <div className="lab-rank" key={m.at}><b>{m.text}</b>
                    <select defaultValue="" onChange={(e) => assign(m.text, e.target.value)}><option value="">Teach to…</option>{brain.intents.map((i) => <option key={i.id} value={i.id}>{(i.chip && i.chip.en) || i.id}</option>)}</select></div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
