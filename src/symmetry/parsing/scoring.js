/*
  Feature-aware total. Each feature = its existing landmark / pin score blended with its own segmentation measurement; the share of the
  segmentation part grows with its confidence. Unavailable measurements are NOT estimated: the feature then rests on landmarks only,
  says so (basis), and counts for less.

    featureScore = (1 - a) * landmarkScore + a * segScore         a = MASK_SHARE[f] * confidence
    total        = sum(w_f * r_f * featureScore) / sum(w_f * r_f)  r_f = confidence, or LANDMARK_RELIABILITY * pose for landmarks only
  Weights are a design choice (visual prominence), not a clinical standard.
*/
export const FEATURE_WEIGHTS = { nose: 0.22, eyes: 0.2, mouth: 0.16, brows: 0.12, jaw: 0.14, chin: 0.08, cheeks: 0.08 };
export const MASK_SHARE = { nose: 0.75, eyes: 0.6, mouth: 0.6, brows: 0.65, jaw: 0.6, chin: 0.6, cheeks: 0.55 };
export const LANDMARK_RELIABILITY = 0.35;

export function combineFeatures(landmarkScores, features, poseFactor = 1) {
  const regions = {}, detail = {};
  let sum = 0, weight = 0, reliability = 0, possible = 0;
  for (const [id, w] of Object.entries(FEATURE_WEIGHTS)) {
    const base = landmarkScores[id], f = features && features[id];
    const seg = f && f.available ? f.score : null;
    possible += w;
    if (base == null && seg == null) { detail[id] = { score: null, basis: 'none', confidence: 0, reason: f && f.reason }; continue; }
    let score, basis, r;
    if (seg == null) { score = base; basis = 'landmarks'; r = LANDMARK_RELIABILITY * poseFactor; }
    else if (base == null) { score = seg; basis = 'segmentation'; r = f.confidence; }
    else { const a = MASK_SHARE[id] * f.confidence; score = (1 - a) * base + a * seg; basis = 'both'; r = f.confidence; }
    regions[id] = score;
    detail[id] = { score, basis, confidence: f ? f.confidence : 0, reliability: r, landmark: base == null ? null : base, segmentation: seg, reason: f && f.reason };
    sum += w * r * score; weight += w * r; reliability += w * r;
  }
  const rel = possible ? reliability / possible : 0;
  return { total: weight > 0 ? Math.max(0, Math.min(100, sum / weight)) : null, regions, detail, reliability: rel, reliabilityTier: rel >= 0.65 ? 'good' : rel >= 0.4 ? 'moderate' : 'low' };
}
