/* Usage: node scripts/evaluate.mjs data.json
   [{ "subject":"s1", "condition":"frontal" | "pose:yaw10" | "light:left", "score":81.2,
      "manual":{"33":[x,y],"263":[x,y],...}, "auto":{...},
      "manualMidline":[[x,y],[x,y]],            // drawn by the annotator, never computed from landmarks
      "manualJaw":[[x,y],...], "autoJaw":[[x,y],...] }]                                            */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { robustMidline } from '../src/symmetry/reference.js';

const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
export const percentile = (v, p) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), i = (s.length - 1) * p, l = Math.floor(i); return s[l] + (s[Math.ceil(i)] - s[l]) * (i - l); };
const sd = (v) => (v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - mean(v)) ** 2, 0) / (v.length - 1)) : null);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const dense = (line) => line.flatMap((p, i) => (i ? Array.from({ length: 20 }, (_, k) => [0, 1].map((d) => line[i - 1][d] + ((p[d] - line[i - 1][d]) * (k + 1)) / 20)) : [p]));
export function chamfer(a, b) {
  const x = dense(a), y = dense(b), one = (p, q) => mean(p.map((u) => Math.min(...q.map((v) => dist(u, v)))));
  return (one(x, y) + one(y, x)) / 2;
}
const toLm = (o) => { const l = []; for (const [k, [x, y]] of Object.entries(o)) l[k] = { x, y }; return l; };

export function evaluate(data) {
  const records = data.map((d) => {
    const S = dist(d.manual['33'], d.manual['263']);
    const errors = Object.keys(d.manual).filter((k) => d.auto[k]).map((k) => dist(d.manual[k], d.auto[k]) / S);
    let midline = null;
    if (d.manualMidline) {
      const [p, q] = d.manualMidline, a = robustMidline(toLm(d.auto), p[1], q[1]);
      if (a) midline = (Math.abs(a.A.x - p[0]) + Math.abs(a.B.x - q[0])) / 2 / S;
    }
    return { subject: d.subject, condition: d.condition, score: d.score ?? null, errors, nme: mean(errors), midline, contour: d.manualJaw && d.autoJaw ? chamfer(d.manualJaw, d.autoJaw) / S : null };
  });
  const all = records.flatMap((r) => r.errors), num = (v) => v.filter((x) => x != null);
  const groups = {};
  for (const r of records) (groups[`${r.subject} | ${r.condition}`] ||= []).push(r);
  const repeatability = Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, { n: g.length, meanScore: mean(num(g.map((r) => r.score))), scoreSD: sd(num(g.map((r) => r.score))), nmeSD: sd(num(g.map((r) => r.nme))) }]));
  const sensitivity = {};
  for (const [k, g] of Object.entries(repeatability)) {
    const [subject, condition] = k.split(' | '), base = repeatability[`${subject} | frontal`];
    if (condition !== 'frontal' && base && g.meanScore != null && base.meanScore != null) sensitivity[k] = { scoreChange: g.meanScore - base.meanScore };
  }
  return {
    images: records.length, landmarkError: { mean: mean(all), median: percentile(all, 0.5), p95: percentile(all, 0.95) },
    midlineError: mean(num(records.map((r) => r.midline))), jawChamfer: mean(num(records.map((r) => r.contour))), repeatability, sensitivity,
    note: 'Descriptive only. A small or synthetic set is not scientific validation.',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(evaluate(JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))), null, 2));
