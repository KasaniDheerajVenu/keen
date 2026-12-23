import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig(({ mode, command }) => {
  const envDir = fileURLToPath(new URL('.', import.meta.url));
  const env = { ...loadEnv(mode, envDir, ''), ...process.env };
  const apiOrigin = env.API_PROXY_TARGET;
  if (command === 'serve' && !apiOrigin) throw new Error('Set API_PROXY_TARGET in frontend/.env for the local API proxy');
  if (apiOrigin) {
    const apiUrl = new URL(apiOrigin);
    if (!['http:', 'https:'].includes(apiUrl.protocol) || apiUrl.username || apiUrl.password || apiUrl.pathname !== '/' || apiUrl.search || apiUrl.hash) {
      throw new Error('API_PROXY_TARGET must be an HTTP(S) origin without credentials, query, hash or path');
    }
  }
  const frontendPort = Number(env.FRONTEND_PORT || 5173);
  if (!Number.isInteger(frontendPort) || frontendPort < 1 || frontendPort > 65535) throw new Error('FRONTEND_PORT must be a valid TCP port');
  return {
  envDir,
  plugins: [react(), tailwindcss()],
  ...(command === 'serve' ? { server: { port: frontendPort, strictPort: true,
    proxy: { '/api': { target: apiOrigin }, '/health': { target: apiOrigin } } } } : {}),
  build: { rollupOptions: { output: { manualChunks(id) {
    if (id.includes('/node_modules/three/') || id.includes('/node_modules/@react-three/')) return 'three';
    if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) return 'framework';
    if (id.includes('/node_modules/lucide-react/')) return 'icons';
    if (id.includes('/node_modules/motion/')) return 'motion';
    if (id.includes('/node_modules/recharts/') || id.includes('/node_modules/d3-')) return 'charts';
    if (id.includes('/node_modules/@tanstack/')) return 'data-tools';
  } } } },
  };
});

