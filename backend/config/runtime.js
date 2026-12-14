// Older deployment instructions used true/false. Map true to one trusted
// ingress hop rather than Express's unrestricted trust-proxy setting.
const parseTrustProxy = value => {
  if (value === undefined || value === '' || value === 'false' || value === '0') return false;
  if (value === 'true') return 1;
  const hops = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(hops) || hops < 1) throw new Error('TRUST_PROXY must be false, true (one proxy), or a positive number of trusted proxy hops');
  return hops;
};
const parsePort = value => {
  const raw = value === undefined || value === '' ? '5000' : String(value);
  if (!/^\d+$/.test(raw) || !Number.isInteger(Number(raw)) || Number(raw) > 65535) throw new Error('PORT must be a numeric TCP port between 0 and 65535');
  return Number(raw);
};
module.exports = { parseTrustProxy, parsePort };
