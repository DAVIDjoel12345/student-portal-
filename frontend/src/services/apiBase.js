// Production deployments must never fall back to the visitor's localhost.
export const normalizeApiBase = value => {
  const raw = String(value || '').trim();
  if (!raw || /^\/api\/*$/.test(raw)) return '/api';
  let url;
  try { url = new URL(raw); }
  catch { throw new Error('VITE_API_URL must be /api or your backend HTTPS URL ending in /api.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('VITE_API_URL must be a public HTTP(S) API URL without credentials, query parameters or fragments.');
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname && pathname !== '/api') throw new Error('VITE_API_URL must point to the backend origin or its /api endpoint.');
  return `${url.origin}/api`;
};
