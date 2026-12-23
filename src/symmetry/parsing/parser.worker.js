/*
  Face parsing in a Web Worker (the UI never blocks). The photo never leaves the device: only the model file is downloaded, once,
  and kept in Cache Storage. Backend order: WebGPU, then WASM.
  Messages in:  {type:'load', url}  {type:'run', id, rgba (ArrayBuffer), tta}
  Messages out: {type:'progress', loaded, total} {type:'ready', backend} {type:'result', id, probs, ms} {type:'error', id, message}
*/
import * as ort from 'onnxruntime-web/webgpu';
import { NC, SIZE } from './classes.js';
import { addSoftmax, quantize, toTensor } from './tensor.js';

const CACHE = 'face-parsing-v1';
let session = null, backend = null, bytes = null;

async function download(url) {
  let cache = null;
  try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer()); } catch (e) { cache = null; }
  const res = await fetch(url);
  const type = res.headers.get('content-type') || '';
  if (!res.ok || /text\/html/i.test(type)) throw new Error('model file unavailable: ' + url);
  const total = +res.headers.get('content-length') || 26.3e6, reader = res.body.getReader(), chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    self.postMessage({ type: 'progress', loaded: got, total });
  }
  const out = new Uint8Array(got);
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  if (cache) { try { await cache.put(url, new Response(out)); } catch (e) { /* quota: stays uncached */ } }
  return out;
}

async function create(providers) {
  for (const p of providers) {
    try {
      self.postMessage({ type: 'init', backend: p });             // lets the page time each start-up attempt
      if (p === 'webgpu' && !(self.navigator.gpu && await self.navigator.gpu.requestAdapter())) continue;
      const s = await ort.InferenceSession.create(bytes, { executionProviders: [p], graphOptimizationLevel: 'all' });
      return [s, p];
    } catch (e) { if (p === providers[providers.length - 1]) throw e; }
  }
  throw new Error('no usable backend');
}

async function infer(rgba, flip) {
  const input = new ort.Tensor('float32', toTensor(rgba, flip), [1, 3, SIZE, SIZE]);
  const out = await session.run({ input });
  const t = out.output;
  if (t.dims[1] !== NC || t.dims[2] !== SIZE) throw new Error('unexpected output shape ' + t.dims.join('x'));
  const data = t.location === 'gpu-buffer' ? await t.getData() : t.data;
  input.dispose(); t.dispose();
  return data;
}

async function run(rgba, tta) {
  const acc = new Float32Array(NC * SIZE * SIZE), passes = tta ? [false, true] : [false];
  for (const flip of passes) addSoftmax(acc, await infer(rgba, flip), 1 / passes.length, flip);
  return quantize(acc);
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      ort.env.wasm.numThreads = 1;                                    // threads need cross-origin isolation, which would break sign-in pop-ups
      bytes = await download(m.url);
      [session, backend] = await create(m.providers || ['webgpu', 'wasm']);
      self.postMessage({ type: 'ready', backend });
    } else if (m.type === 'run') {
      const t0 = performance.now(), rgba = new Uint8ClampedArray(m.rgba);
      let probs;
      try { probs = await run(rgba, m.tta); }
      catch (e) {
        if (backend !== 'webgpu') throw e;                            // a GPU driver that fails at run time: rebuild on WASM once
        [session, backend] = await create(['wasm']);
        probs = await run(rgba, m.tta);
      }
      self.postMessage({ type: 'result', id: m.id, probs, backend, ms: performance.now() - t0 }, [probs.buffer]);
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: m.id, load: m.type === 'load', message: String((e && e.message) || e) });
  }
};
