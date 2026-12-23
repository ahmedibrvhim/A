// Main-thread side of the parsing worker: one worker, one session, reused for every photo.
export const MODEL_URL = '/models/face_parsing_resnet18_fp16.onnx';
let worker = null, ready = null, seq = 0, active = null, gpuBroken = false;
const GPU_TIMEOUT = 20000;                                   // a stalled WebGPU driver: restart on WASM instead of giving up
// start-up limits: no download data for STALL ms, or a backend that does not start in time, is treated as failed
export const LIMITS = { stall: 30000, initGpu: 20000, initWasm: 90000 };
const pending = new Map();
let listener = () => {};

function kill() { if (worker) worker.terminate(); worker = null; ready = null; pending.forEach((p) => p.reject(new Error('parser stopped'))); pending.clear(); }

export function loadParser(onProgress) {
  if (onProgress) listener = onProgress;
  if (ready) return ready;
  const w = new Worker(new URL('./parser.worker.js', import.meta.url), { type: 'module' });
  worker = w;
  ready = new Promise((resolve, reject) => {
    let watchdog = 0;
    const fail = (message) => { clearTimeout(watchdog); reject(new Error(message)); kill(); };
    const watch = (ms, then) => { clearTimeout(watchdog); watchdog = setTimeout(then, ms); };
    // a hung WebGPU start cannot be interrupted: drop the worker and start a WASM-only one
    const retryOnWasm = () => { gpuBroken = true; w.terminate(); worker = null; ready = null; loadParser().then(resolve, reject); };
    w.onerror = (e) => fail(e.message || 'worker failed');
    w.onmessage = ({ data: m }) => {
      if (m.type === 'progress') { watch(LIMITS.stall, () => fail('model download stalled')); listener(m.loaded, m.total); }
      else if (m.type === 'init') watch(m.backend === 'webgpu' ? LIMITS.initGpu : LIMITS.initWasm, m.backend === 'webgpu' ? retryOnWasm : () => fail('parser did not start'));
      else if (m.type === 'ready') { clearTimeout(watchdog); active = m.backend; resolve({ backend: m.backend }); }
      else if (m.type === 'error' && m.load) fail(m.message);
      else {
        const p = pending.get(m.id); if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        if (m.type === 'result') p.resolve(m); else p.reject(new Error(m.message));
      }
    };
    watch(LIMITS.stall, () => fail('model download did not start'));
    w.postMessage({ type: 'load', url: new URL(MODEL_URL, self.location.origin).href, providers: gpuBroken ? ['wasm'] : ['webgpu', 'wasm'] });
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
