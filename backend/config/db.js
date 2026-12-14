const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'academic_portal.db');
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

let db = null;

const getDb = () => {
  if (!db) {
    db = new sqlite3.Database(dbPath, (err) => {
      if (err) console.error('Database connection error:', err.message);
      else console.log('Connected to SQLite database');
    });
    db.run('PRAGMA foreign_keys = ON');
    db.configure('busyTimeout', 5000);
  }
  return db;
};

const closeDb = async () => {
  await pending;
  const connection = db;
  if (!connection) return;
  await new Promise((resolve, reject) => connection.close(error => error ? reject(error) : resolve()));
  if (db === connection) db = null;
};

const rawRun = (sql, params = []) => new Promise((resolve, reject) => {
  getDb().run(sql, params, function(err) { if (err) reject(err); else resolve(this); });
});

const rawGet = (sql, params = []) => new Promise((resolve, reject) => {
  getDb().get(sql, params, (err, row) => { if (err) reject(err); else resolve(row); });
});

const rawAll = (sql, params = []) => new Promise((resolve, reject) => {
  getDb().all(sql, params, (err, rows) => { if (err) reject(err); else resolve(rows); });
});

// A transaction owns the connection until commit; unrelated requests queue behind it.
const { AsyncLocalStorage } = require('async_hooks');
const context = new AsyncLocalStorage();
let pending = Promise.resolve();
const schedule = fn => {
  if (context.getStore()) return fn();
  const result = pending.then(fn);
  pending = result.catch(() => {});
  return result;
};
const run = (...args) => schedule(() => rawRun(...args));
const get = (...args) => schedule(() => rawGet(...args));
const all = (...args) => schedule(() => rawAll(...args));
const transaction = fn => schedule(() => context.run(true, async () => {
  await rawRun('BEGIN IMMEDIATE');
  try { const value = await fn(); await rawRun('COMMIT'); return value; }
  catch (error) { await rawRun('ROLLBACK'); throw error; }
}));
module.exports = { getDb, closeDb, run, get, all, transaction };
