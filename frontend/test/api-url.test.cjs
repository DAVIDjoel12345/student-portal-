const { test } = require('node:test');
const assert = require('node:assert/strict');
test('API URLs use the backend API path and never default to visitor localhost', async () => {
  const { normalizeApiBase } = await import('../src/services/apiBase.js');
  for (const value of [undefined, '', '/api', '/api/']) assert.equal(normalizeApiBase(value), '/api');
  for (const value of ['https://backend.example', 'https://backend.example/', 'https://backend.example/api/', ' https://backend.example/api ']) assert.equal(normalizeApiBase(value), 'https://backend.example/api');
  assert.equal(normalizeApiBase('http://localhost:5000'), 'http://localhost:5000/api');
  for (const value of ['backend.example', 'ftp://backend.example', 'https://backend.example/auth', 'https://user:secret@backend.example', 'https://backend.example/api?token=value']) assert.throws(() => normalizeApiBase(value), /VITE_API_URL/);
});
