import { PAIRS } from '../src/symmetry/math.js';
export const loadModels = async () => ({});
export const subscribeModelProgress = (f) => { f({ phase: 'ready', fraction: 1 }); return () => {}; };
export async function analyzeFile() {
  const W = 600, H = 600, canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d'); g.fillStyle = '#c9a38a'; g.beginPath(); g.ellipse(300, 300, 160, 210, 0, 0, 7); g.fill();
  const lm = Array.from({ length: 478 }, (_, i) => ({ x: 300 + ((i % 9) - 4) * 8, y: 200 + (i % 23) * 8, z: 0 }));
  const put = (i, x, y) => { lm[i] = { x, y, z: 0 }; };
  PAIRS.forEach((p, n) => { put(p.l, 215 - n * 4, 180 + n * 18); put(p.r, 388 + n * 4, 180 + n * 18); });
  [[10, 300, 100], [152, 300, 500], [168, 300, 215], [1, 304, 310], [6, 301, 235], [164, 300, 350]].forEach((q) => put(...q));
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (((x - 300) / 160) ** 2 + ((y - 300) / 210) ** 2 < 1) mask[y * W + x] = 1;
  return { canvas, width: W, height: H, scale: 1, rotateBy: 0, lm, unrot: null, ipd: 170, ipdOrig: 170, drift: 0, poseReliable: true, rollCheck: { agree: true, diff: 0 },
    pose: { level: 'ok', turn: 0, nod: 0, cheekRatio: 1 }, rawAutoMask: mask, confidenceFilteredMask: mask, validity: new Uint8Array(W * H).fill(1), faceProb: null, maskConfidence: 0.95, maskUsable: true, landmarksInMask: 1 };
}
