import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { normalizeApiBase } from './src/services/apiBase';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Validate manual/Railpack builds too, rather than only Docker builds.
  normalizeApiBase(process.env.VITE_API_URL || env.VITE_API_URL);
  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0', port: 3000,
      proxy: { '/api': { target: env.API_PROXY_TARGET || 'http://localhost:5000', changeOrigin: true } },
    },
    preview: { host: '0.0.0.0' },
  };
});
