import { FEATURES } from './features.js';
import { reflectPoint } from './math.js';

// outlines of one feature in photo pixels (edge-snapped where available) and their mirror image across the midline
export function mirroredLoops(analysis, f, mid) {
  const own = (analysis.featureLoops && analysis.featureLoops[f.id]) || f.loops.map((ids) => ids.map((i) => [analysis.lm[i].x, analysis.lm[i].y]));
  const mirror = own.map((loop) => loop.map(([x, y]) => { const p = reflectPoint({ x, y }, mid.A, mid.B); return [p.x, p.y]; }));
  return { own, mirror };
}

const inside = (loops, x, y) => loops.some((l) => {
  let hit = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    if ((l[i][1] > y) !== (l[j][1] > y) && x < ((l[j][0] - l[i][0]) * (y - l[i][1])) / (l[j][1] - l[i][1]) + l[i][0]) hit = !hit;
  }
  return hit;
});

// % of the area that does NOT overlap its mirror image (0 = perfect). Only features whose outline is read from the pixels.
export function featureMismatch(analysis, mid) {
  const out = {};
  for (const f of FEATURES) {
    if (!analysis.featureLoops || !analysis.featureLoops[f.id]) continue;
    const { own, mirror } = mirroredLoops(analysis, f, mid);
    const all = own.concat(mirror).flat(), xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
    let both = 0, any = 0;
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += 0.5) for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.5) {
      const a = inside(own, x, y), b = inside(mirror, x, y);
      if (a || b) { any++; if (a && b) both++; }
    }
    if (any) out[f.id] = 100 * (1 - both / any);
  }
  return out;
}
