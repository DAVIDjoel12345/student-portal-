require('dotenv').config({ path: require('path').join(__dirname, '.env') });
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET.startsWith('your-')) throw new Error('JWT_SECRET must be a private random secret of at least 32 characters');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { get, closeDb } = require('./config/db');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:3000', credentials: true }));
app.use(express.json({ limit: '10kb' }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 100, standardHeaders: true, legacyHeaders: false }));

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
app.use((err, req, res, next) => { console.error(err.stack); res.status(err.status || 500).json({ error: err.status === 400 ? 'Invalid JSON request' : 'Internal server error' }); });

if (require.main === module) {
const server = app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

const shutdown = () => { server.close(() => { closeDb(); process.exit(0); }); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

}
module.exports = app;
