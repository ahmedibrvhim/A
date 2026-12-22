// Test-only build of the REAL Symmetry page; only sign-in and the MediaPipe pipeline are replaced.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const stubs = { '../symmetry/pipeline.js': './stub-pipeline.js', '../context/AuthContext.jsx': './stub-auth.js' };
export default defineConfig({ root: here('.'), publicDir: here('../public'), server: { fs: { allow: [here('..')] } }, plugins: [{ name: 'stubs', enforce: 'pre', resolveId: (id, from) => (stubs[id] && from?.includes('/src/pages/') ? here(stubs[id]) : null) }, react()] });
