import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { AuthState, parseSheetRows, sheetRow, validateEntry, validateStockChange } from '../worker/index.js';

const headers = ['id', 'date', 'type', 'mat', 'unit', 'qty', 'rate', 'total', 'who', 'at'];

test('reads existing entries without changing the ten-column sheet schema', () => {
  const entries = parseSheetRows([
    headers,
    ['old-1', '2026-03-20', 'in', 'Steel', 'kg', 12, 4.25, 51, 'Admin', 1773964800000]
  ]);
  assert.deepEqual(entries[0], {
    id: 'old-1',
    date: '2026-03-20',
    type: 'in',
    mat: 'Steel',
    unit: 'kg',
    qty: 12,
    rate: 4.25,
    who: 'Admin',
    at: 1773964800000
  });
  assert.deepEqual(sheetRow(entries[0]), [
    'old-1', '2026-03-20', 'in', 'Steel', 'kg', 12, 4.25, 51, 'Admin', 1773964800000
  ]);
});

test('rejects invalid dates, unknown types, and non-positive quantities', () => {
  const purchase = { id: 'x1', date: '2026-02-31', type: 'in', mat: 'Steel', unit: 'kg', qty: 1, rate: 2 };
  assert.throws(() => validateEntry(purchase), /valid YYYY-MM-DD/);
  assert.throws(() => validateEntry({ ...purchase, date: '2026-02-28', type: 'other' }), /Entry type/);
  assert.throws(() => validateEntry({ ...purchase, date: '2026-02-28', qty: 0 }), /positive finite/);
});

test('enforces date-specific stock availability but permits a use within stock', () => {
  const stock = [
    { id: 'opening', date: '2026-03-01', type: 'open', mat: 'Steel', unit: 'kg', qty: 10 }
  ];
  assert.doesNotThrow(() => validateStockChange(stock, {
    id: 'use-1', date: '2026-03-02', type: 'out', mat: 'Steel', unit: 'kg', qty: 8
  }));
  assert.throws(() => validateStockChange(stock, {
    id: 'use-2', date: '2026-03-02', type: 'out', mat: 'Steel', unit: 'kg', qty: 11
  }), /Not enough stock/);
});

test('limits login attempts and revokes sessions bound to their CSRF proof', async () => {
  const values = new Map();
  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, value); },
    async delete(key) { return values.delete(key); },
    async setAlarm() {}
  };
  const auth = new AuthState({ storage });
  const call = (path, body) => auth.fetch(new Request('https://auth-state.internal' + path, {
    method: 'POST',
    body: JSON.stringify(body)
  }));
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await (await call('/rate-limit', { key: 'ip-hash' })).json()).allowed, true);
  }
  assert.equal((await (await call('/rate-limit', { key: 'ip-hash' })).json()).allowed, false);

  await call('/session/create', { tokenHash: 'token-hash', csrfHash: 'csrf-hash', expiresAt: Date.now() + 60_000 });
  assert.equal((await (await call('/session/verify', { tokenHash: 'token-hash', csrfHash: 'csrf-hash' })).json()).ok, true);
  assert.equal((await (await call('/session/verify', { tokenHash: 'token-hash', csrfHash: 'wrong' })).json()).ok, false);
  await call('/session/revoke', { tokenHash: 'token-hash' });
  assert.equal((await (await call('/session/verify', { tokenHash: 'token-hash', csrfHash: 'csrf-hash' })).json()).ok, false);
});

test('enforces exact-origin CORS and rejects protected API calls without a session', async () => {
  const env = { FRONTEND_ORIGIN: 'https://abhimewada01.github.io' };
  const denied = await worker.fetch(new Request('https://worker.example/api/entries', {
    headers: { Origin: 'https://attacker.example' }
  }), env);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);

  const preflight = await worker.fetch(new Request('https://worker.example/api/entries', {
    method: 'OPTIONS',
    headers: { Origin: env.FRONTEND_ORIGIN }
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), env.FRONTEND_ORIGIN);

  const protectedRequest = await worker.fetch(new Request('https://worker.example/api/entries', {
    headers: { Origin: env.FRONTEND_ORIGIN }
  }), env);
  assert.equal(protectedRequest.status, 401);
});
