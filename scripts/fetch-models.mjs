// Puts the scanner's files under public/models so they are served from your own site (same origin, long cache):
//   public/models/wasm/*                      copied from node_modules/@mediapipe/tasks-vision/wasm (always matches the pinned version)
//   public/models/face_landmarker.task        downloaded once from Google storage
//   public/models/selfie_multiclass_256x256.tflite   (fallback only)
//   public/models/face_parsing_resnet18_fp16.onnx    COMMIT THIS FILE (made by scripts/convert-model.py, see docs/face-parsing.md)
// Runs automatically before `npm run dev` and `npm run build`. Files that already exist are skipped, so you can also commit them.
// If a download fails the build still succeeds: the page falls back to the public servers at run time.
import { cpSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'models');
mkdirSync(out, { recursive: true });

const FILES = [
  ['face_landmarker.task', 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'],
  ['selfie_multiclass_256x256.tflite', 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite'],
];

const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
if (existsSync(wasmSrc)) {
  cpSync(wasmSrc, join(out, 'wasm'), { recursive: true });
  console.log('[models] wasm runtime copied');
} else {
  console.warn('[models] node_modules/@mediapipe/tasks-vision/wasm not found - run npm install first (the page will use the CDN for the runtime)');
}

for (const [name, url] of FILES) {
  const dest = join(out, name);
  if (existsSync(dest) && statSync(dest).size > 1_000_000) { console.log(`[models] ${name} already there`); continue; }
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1_000_000) throw new Error('file too small (' + buf.length + ' bytes)');
    writeFileSync(dest, buf);
    console.log(`[models] ${name} downloaded (${(buf.length / 1048576).toFixed(1)} MB)`);
  } catch (e) {
    console.warn(`[models] could not download ${name}: ${e.message} - the page will fall back to the public server`);
  }
}

if (!existsSync(join(out, 'face_parsing_resnet18_fp16.onnx'))) console.warn('[models] face_parsing_resnet18_fp16.onnx is missing - the page will use the basic segmenter (see docs/face-parsing.md)');
