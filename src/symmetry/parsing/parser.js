// Main-thread side of the parsing worker: one worker, one session, reused for every photo.
export const MODEL_URL = '/models/face_parsing_resnet18_fp16.onnx';
let worker = null, ready = null, seq = 0, active = null, gpuBroken = false;
const GPU_TIMEOUT = 20000;                                   // a stalled WebGPU driver: restart on WASM instead of giving up
const pending = new Map();

function kill() { if (worker) worker.terminate(); worker = null; ready = null; pending.forEach((p) => p.reject(new Error('parser stopped'))); pending.clear(); }

export function loadParser(onProgress = () => {}) {
  if (ready) return ready;
  worker = new Worker(new URL('./parser.worker.js', import.meta.url), { type: 'module' });
  ready = new Promise((resolve, reject) => {
    worker.onerror = (e) => { reject(new Error(e.message || 'worker failed')); kill(); };
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'progress') onProgress(m.loaded, m.total);
      else if (m.type === 'ready') { active = m.backend; resolve({ backend: m.backend }); }
      else if (m.type === 'error' && m.load) { reject(new Error(m.message)); kill(); }
      else {
        const p = pending.get(m.id); if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        if (m.type === 'result') p.resolve(m); else p.reject(new Error(m.message));
      }
    };
    worker.postMessage({ type: 'load', url: new URL(MODEL_URL, self.location.origin).href, providers: gpuBroken ? ['wasm'] : ['webgpu', 'wasm'] });
  });
  return ready;
}

// rgba: Uint8ClampedArray of the 512 x 512 face crop. Resolves { probs: Uint8Array(19*512*512), backend, ms }.
export async function parseCrop(rgba, { tta = true, timeout = 90000 } = {}) {
  await loadParser();
  const onGpu = active === 'webgpu';
  try { return await runOnce(rgba, tta, onGpu ? GPU_TIMEOUT : timeout); }
  catch (e) {
    if (!onGpu) throw e;
    gpuBroken = true; kill();
    await loadParser();
    return runOnce(rgba, tta, timeout);
  }
}

function runOnce(rgba, tta, timeout) {
  const id = ++seq, buf = rgba.slice().buffer;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('parsing timed out')); kill(); }, timeout);
    pending.set(id, { resolve, reject, timer });
    worker.postMessage({ type: 'run', id, rgba: buf, tta }, [buf]);
  });
}
