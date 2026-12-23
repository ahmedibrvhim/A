import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { writeManifest, VOICE_DIR } from './scripts/voice-manifest.mjs';

// Keeps public/voice/clips/manifest.json in sync with the clips folder (on start, build, and when files change in dev).
function voiceManifest() {
  return {
    name: 'voice-manifest',
    buildStart() { writeManifest(); },
    configureServer(server) {
      server.watcher.add(VOICE_DIR);
      const onChange = (f) => { if (f.includes('voice') && !f.endsWith('manifest.json')) writeManifest(); };
      server.watcher.on('add', onChange);
      server.watcher.on('unlink', onChange);
    },
  };
}

export default defineConfig({
  plugins: [react(), voiceManifest()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },          // keeps the runtime's .wasm next to its loader in dev
});
