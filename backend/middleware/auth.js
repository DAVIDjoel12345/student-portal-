const jwt = require('jsonwebtoken');
const { get } = require('../config/db');
const options = { issuer: 'academic-record-portal', audience: 'academic-record-portal-client' };
const authenticateToken = async (req, res, next) => {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ error: 'Access token required', code: 'SESSION_EXPIRED' });
  let decoded;
  try { decoded = jwt.verify(match[1], process.env.JWT_SECRET, options); }
  catch { return res.status(401).json({ error: 'Invalid token', code: 'SESSION_EXPIRED' }); }
  try {
    const user = await get('SELECT * FROM users WHERE id=?', [decoded.id]);
    if (!user || user.status !== 'active' || decoded.stepUp || decoded.version !== user.token_version || decoded.role !== user.role) return res.status(401).json({ error: 'Session expired. Sign in again.', code: 'SESSION_EXPIRED' });
    req.user = { id: user.id, role: user.role, loginId: user.login_id, version: user.token_version };
    next();
  } catch (error) { next(error); }
};
const requireRole = role => (req, res, next) => req.user?.role === role ? next() : res.status(403).json({ error: 'Insufficient permissions' });
module.exports = { authenticateToken, requireRole };
