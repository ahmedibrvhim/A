// Glue between the pure modules and the rest of the app.
import { FACE_AXIS_IDS, fitAnatomicalMidline } from '../math.js';
import { analyzeFeatures, captureFactors } from './metrics.js';
import { combineFeatures } from './scoring.js';

export const faceAxis = (lm, mid) => fitAnatomicalMidline(lm, mid.A.y, mid.B.y, FACE_AXIS_IDS);

// analysis.parse = { labels, conf, gray }. `labels` may be the editor's corrected copy. `axisMid` = the (possibly dragged) midline.
export function measure(analysis, labels, lighting, axisMid, edited) {
  const { parse, lm, ipd, width: W, height: H, pose } = analysis;
  const axis = axisMid || faceAxis(lm, { A: { y: lm[10].y }, B: { y: lm[152].y } });
  return analyzeFeatures({ labels, conf: parse.conf, gray: parse.gray, W, H, lm, axis, ipd, pose, lighting, edited });
}
export const poseFactorOf = (analysis) => captureFactors({ pose: analysis.pose, ipd: analysis.ipd }).pose;
export { combineFeatures };
