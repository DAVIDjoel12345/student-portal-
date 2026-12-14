require('dotenv').config({ path: require('path').join(__dirname, '.env') });
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET.startsWith('your-')) throw new Error('JWT_SECRET must be a private random secret of at least 32 characters');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { get, closeDb } = require('./config/db');

const app = express();
const PORT = require('./config/runtime').parsePort(process.env.PORT);

app.set('trust proxy', require('./config/runtime').parseTrustProxy(process.env.TRUST_PROXY));
app.set('json replacer', (key, value) => {
  if ((key.endsWith('_at') || key === 'locked_until') && typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return value.replace(' ', 'T') + 'Z';
  return value;
});
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:3000', credentials: true }));
app.use(express.json({ limit: '10kb' }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 50, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again later.' } }));

app.get('/', (req, res) => res.json({ 
  name: 'Secure Student Academic Record Portal API',
  version: '1.0.0',
  status: 'running',
  endpoints: {
    health: '/api/health',
    auth: '/api/auth',
    records: '/api/records',
    admin: '/api/admin',
    student: '/api/students'
  }
}));

app.get(['/health', '/api/health'], async (req, res) => { try { await get('SELECT 1'); res.json({ status: 'ok', database: 'connected' }); } catch { res.status(503).json({ status: 'error', database: 'disconnected' }); } });

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/records', require('./routes/recordRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));
app.use('/api/students', require('./routes/studentRoutes'));

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const constraint = err.code === 'SQLITE_CONSTRAINT';
  const status = constraint ? 409 : (err.status || 500);
  if (status >= 500) console.error(err.stack);
  const error = constraint ? 'This value already exists or conflicts with a related record' : status >= 500 && !err.expose ? 'Internal server error' : err.type === 'entity.parse.failed' ? 'Invalid JSON request' : err.message;
  res.status(status).json({ error });
});

if (require.main === module) {
  console.log(`API startup: preparing database before listening on 0.0.0.0:${PORT}`);
  const startupTimeout = setTimeout(() => {
    console.error('API startup timed out before the HTTP listener became ready');
    process.exit(1);
  }, 120000);
  require('./scripts/migrate').runMigrations().then(async () => {
    const admin = await require('./services/configuredAdmin').provisionConfiguredAdmin();
    if (admin.configured) console.log('Configured administrator account is ready');
    console.log(`API startup: migrations finished; opening HTTP listener on 0.0.0.0:${PORT}`);
    const server = app.listen(PORT, '0.0.0.0', () => {
      clearTimeout(startupTimeout);
      console.log(`Server running on port ${server.address().port}`);
      console.log(`API listening on 0.0.0.0:${server.address().port}; health check /api/health`);
    });
    server.on('error', async error => {
      clearTimeout(startupTimeout);
      console.error('Unable to start API:', error.message);
      await closeDb();
      process.exitCode = 1;
    });
    const shutdown = () => { server.close(async () => { await closeDb(); process.exit(0); }); };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }).catch(async error => {
    clearTimeout(startupTimeout);
    console.error('Database initialization failed:', error.message);
    await closeDb();
    process.exitCode = 1;
  });
}
module.exports = app;
