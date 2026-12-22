const HEADERS = ['id', 'date', 'type', 'mat', 'unit', 'qty', 'rate', 'total', 'who', 'at'];
const encoder = new TextEncoder();
let googleToken;
let googleTokenExpiresAt = 0;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-CSRF-Token',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
}

function bytesToHex(bytes) {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('Invalid hexadecimal secret.');
  return Uint8Array.from(value.match(/.{2}/g), byte => parseInt(byte, 16));
}

function base64Url(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function sha256(value) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return base64Url(bytes);
}

async function derivePasswordHash(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations: 600_000 },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function authState(env) {
  return env.AUTH_STATE.get(env.AUTH_STATE.idFromName('global'));
}

async function stateCall(env, route, payload) {
  const response = await authState(env).fetch('https://auth-state.internal' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Authentication state request failed.');
  return result;
}

async function readJson(request) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > 512_000) throw new ApiError(413, 'Request body is too large.');
  const text = await request.text();
  if (text.length > 512_000) throw new ApiError(413, 'Request body is too large.');
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'Request body must be valid JSON.');
  }
}

export function validateEntry(value, idOverride) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'Entry must be an object.');
  const id = idOverride || value.id;
  const date = String(value.date || '');
  const type = String(value.type || '');
  const mat = String(value.mat || '').trim();
  const unit = String(value.unit || '').trim();
  const who = String(value.who || '').trim();
  const qty = Number(value.qty);
  const rate = type === 'out' ? 0 : Number(value.rate);
  const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const parsedDate = dateParts ? new Date(`${date}T00:00:00Z`) : null;
  if (!id || String(id).length > 100 || /[\u0000-\u001f]/.test(String(id))) throw new ApiError(400, 'Entry ID is invalid.');
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) throw new ApiError(400, 'Date must be a valid YYYY-MM-DD date.');
  if (!['in', 'out', 'open'].includes(type)) throw new ApiError(400, 'Entry type is invalid.');
  if (!mat || mat.length > 60 || /[\u0000-\u001f]/.test(mat)) throw new ApiError(400, 'Item name is invalid.');
  if (!unit || unit.length > 15 || /[\u0000-\u001f]/.test(unit)) throw new ApiError(400, 'Unit is invalid.');
  if (!Number.isFinite(qty) || qty <= 0 || qty > 1_000_000_000) throw new ApiError(400, 'Quantity must be a positive finite number.');
  if (!Number.isFinite(rate) || rate < 0 || rate > 1_000_000_000 || (type !== 'out' && rate <= 0)) {
    throw new ApiError(400, 'Price per unit must be positive for Purchase and Old Stock entries.');
  }
  if (who.length > 40 || /[\u0000-\u001f]/.test(who)) throw new ApiError(400, 'Name is invalid.');
  const at = Number(value.at) || Date.now();
  if (!Number.isSafeInteger(at) || at < 0) throw new ApiError(400, 'Entry timestamp is invalid.');
  return { id: String(id), date, type, mat, unit, qty, rate, who, at };
}

function sheetDate(value) {
  if (typeof value === 'number' && value > 0) {
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000).toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10);
}

export function parseSheetRows(values) {
  if (!Array.isArray(values) || !values.length) throw new ApiError(500, 'Entries sheet is missing its header row.');
  if (HEADERS.some((header, index) => String(values[0][index] ?? '').trim() !== header)) {
    throw new ApiError(500, 'Entries sheet headers do not match the required existing schema.');
  }
  return values.slice(1).flatMap(row => {
    if (!row || (!row[0] && !row[3])) return [];
    return [{
      id: String(row[0] ?? ''),
      date: sheetDate(row[1]),
      type: String(row[2] || 'out'),
      mat: String(row[3] ?? ''),
      unit: String(row[4] ?? ''),
      qty: Number(row[5]) || 0,
      rate: Number(row[6]) || 0,
      who: String(row[8] ?? ''),
      at: Number(row[9]) || 0
    }];
  });
}

export function sheetRow(entry) {
  return [
    entry.id,
    entry.date,
    entry.type,
    entry.mat,
    entry.unit,
    entry.qty,
    entry.rate,
    Math.round(entry.qty * entry.rate * 100) / 100,
    entry.who,
    entry.at
  ];
}

async function serviceAccountToken(env) {
  if (googleToken && googleTokenExpiresAt > Date.now() + 60_000) return googleToken;
  let credentials;
  try {
    credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON || '');
  } catch {
    throw new ApiError(503, 'GOOGLE_SERVICE_ACCOUNT_JSON secret must contain valid service account JSON.');
  }
  if (!credentials.client_email || !credentials.private_key) throw new ApiError(503, 'Service account email or private key is missing.');

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(JSON.stringify({
    iss: credentials.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claims}`;
  const pem = credentials.private_key.replace(/\\n/g, '\n').replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), character => character.charCodeAt(0)), {
    name: 'RSASSA-PKCS1-v1_5',
    hash: 'SHA-256'
  }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned));
  const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });
  const body = await response.json();
  if (!response.ok || !body.access_token) throw new ApiError(502, 'Google service-account authentication failed.');
  googleToken = body.access_token;
  googleTokenExpiresAt = Date.now() + Number(body.expires_in || 3600) * 1000;
  return googleToken;
}

async function sheetsRequest(env, path, options = {}) {
  if (!env.GOOGLE_SHEET_ID) throw new ApiError(503, 'GOOGLE_SHEET_ID Worker secret is not configured.');
  const token = await serviceAccountToken(env);
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(env.GOOGLE_SHEET_ID)}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Google Sheets API request failed:', response.status, body.error?.status || 'unknown');
    throw new ApiError(502, 'Google Sheets request failed (HTTP ' + response.status + ').');
  }
  return body;
}

async function getEntries(env, filters = {}) {
  const result = await sheetsRequest(env, '/values/Entries!A1%3AJ');
  let entries = parseSheetRows(result.values || []);
  const query = String(filters.get('q') || filters.get('search') || '').trim().toLowerCase();
  const type = filters.get('type');
  const from = filters.get('from');
  const to = filters.get('to');
  const mat = filters.get('mat')?.toLowerCase();
  const unit = filters.get('unit');
  if (query) entries = entries.filter(entry => entry.mat.toLowerCase().includes(query));
  if (type) entries = entries.filter(entry => entry.type === type);
  if (from) entries = entries.filter(entry => entry.date >= from);
  if (to) entries = entries.filter(entry => entry.date <= to);
  if (mat) entries = entries.filter(entry => entry.mat.toLowerCase() === mat);
  if (unit) entries = entries.filter(entry => entry.unit === unit);
  return entries;
}

export function validateStockChange(entries, proposed, excludedId = '') {
  if (proposed.type !== 'out') return;
  const same = entries.filter(entry => entry.id !== excludedId
    && entry.mat.toLowerCase() === proposed.mat.toLowerCase()
    && entry.unit === proposed.unit);
  const balance = list => list.reduce((sum, entry) => sum + (entry.type === 'out' ? -entry.qty : entry.qty), 0);
  const available = Math.min(balance(same), balance(same.filter(entry => entry.date <= proposed.date)));
  if (proposed.qty > available + 1e-9) throw new ApiError(409, `Not enough stock. Available on this date: ${Math.max(available, 0)} ${proposed.unit}.`);
}

async function verifySession(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const csrfToken = request.headers.get('X-CSRF-Token') || '';
  if (!token || !csrfToken) return null;
  const result = await stateCall(env, '/session/verify', {
    tokenHash: await sha256(token),
    csrfHash: await sha256(csrfToken)
  });
  return result.ok ? result : null;
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/api/auth/login' && request.method === 'POST') {
    const body = await readJson(request);
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!username || username.length > 64 || !password || password.length > 1024) {
      throw new ApiError(400, 'Username or password is invalid.');
    }
    const ipHash = await sha256(request.headers.get('CF-Connecting-IP') || 'unknown-client');
    const rate = await stateCall(env, '/rate-limit', { key: ipHash });
    if (!rate.allowed) return json({ ok: false, error: 'Too many login attempts. Try again in 15 minutes.' }, 429);

    if (!env.ADMIN_PASSWORD_SALT || !env.ADMIN_PASSWORD_HASH || !env.ADMIN_USERNAME) {
      throw new ApiError(503, 'Admin authentication secrets are not configured.');
    }
    let derived;
    try {
      derived = await derivePasswordHash(password, env.ADMIN_PASSWORD_SALT);
    } catch {
      throw new ApiError(503, 'Admin password hash configuration is invalid.');
    }
    const credentialsMatch = safeEqual(username.toLowerCase(), env.ADMIN_USERNAME.toLowerCase())
      && safeEqual(derived, env.ADMIN_PASSWORD_HASH.toLowerCase());
    if (!credentialsMatch) return json({ ok: false, error: 'Invalid username or password.' }, 401);

    await stateCall(env, '/rate-limit/clear', { key: ipHash });
    const token = randomToken();
    const csrfToken = randomToken();
    const ttl = Math.min(Math.max(Number(env.SESSION_TTL_SECONDS) || 3600, 300), 3600);
    const expiresAt = Date.now() + ttl * 1000;
    await stateCall(env, '/session/create', {
      tokenHash: await sha256(token),
      csrfHash: await sha256(csrfToken),
      expiresAt
    });
    return json({
      ok: true,
      user: { username: env.ADMIN_USERNAME, name: 'Admin', role: 'admin' },
      token,
      csrfToken,
      expiresAt
    });
  }

  const auth = await verifySession(request, env);
  if (!auth) return json({ ok: false, error: 'Unauthorized or expired session.' }, 401);
  if (path === '/api/auth/session' && request.method === 'GET') {
    return json({ ok: true, user: { username: env.ADMIN_USERNAME, name: 'Admin', role: 'admin' }, expiresAt: auth.expiresAt });
  }
  if (path === '/api/auth/logout' && request.method === 'POST') {
    const token = (request.headers.get('Authorization') || '').slice(7);
    await stateCall(env, '/session/revoke', { tokenHash: await sha256(token) });
    return json({ ok: true });
  }

  if (path === '/api/entries' && request.method === 'GET') {
    return json({ ok: true, entries: await getEntries(env, url.searchParams) });
  }
  if (path === '/api/entries' && request.method === 'POST') {
    const entry = validateEntry(await readJson(request));
    const current = await getEntries(env);
    if (current.some(item => item.id === entry.id)) throw new ApiError(409, 'Entry ID already exists.');
    validateStockChange(current, entry);
    await sheetsRequest(env, '/values/Entries!A%3AJ:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST',
      body: JSON.stringify({ values: [sheetRow(entry)] })
    });
    return json({ ok: true, entries: await getEntries(env) }, 201);
  }
  if (path === '/api/entries/import' && request.method === 'POST') {
    const body = await readJson(request);
    if (!Array.isArray(body.entries) || body.entries.length > 1000) {
      throw new ApiError(400, 'Import must contain no more than 1000 entries.');
    }
    const current = await getEntries(env);
    const ids = new Set(current.map(entry => entry.id));
    const rows = [];
    let skipped = 0;
    for (const raw of body.entries) {
      const entry = validateEntry(raw);
      if (ids.has(entry.id)) {
        skipped++;
        continue;
      }
      validateStockChange(current, entry);
      ids.add(entry.id);
      current.push(entry);
      rows.push(sheetRow(entry));
    }
    if (rows.length) {
      await sheetsRequest(env, '/values/Entries!A%3AJ:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
        method: 'POST',
        body: JSON.stringify({ values: rows })
      });
    }
    return json({ ok: true, added: rows.length, skipped, entries: await getEntries(env) });
  }

  const entryMatch = /^\/api\/entries\/([^/]+)$/.exec(path);
  if (entryMatch) {
    let id;
    try {
      id = decodeURIComponent(entryMatch[1]);
    } catch {
      throw new ApiError(400, 'Entry ID is invalid.');
    }
    const sheet = await sheetsRequest(env, '/values/Entries!A1%3AJ');
    const rows = sheet.values || [];
    const rowIndex = rows.findIndex((row, index) => index > 0 && String(row[0] ?? '') === id);
    if (rowIndex < 1) throw new ApiError(404, 'Entry not found.');
    const rowNumber = rowIndex + 1;
    if (request.method === 'PUT') {
      const entry = validateEntry(await readJson(request), id);
      const current = parseSheetRows(rows);
      validateStockChange(current, entry, id);
      await sheetsRequest(env, `/values/Entries!A${rowNumber}%3AJ${rowNumber}?valueInputOption=RAW`, {
        method: 'PUT',
        body: JSON.stringify({ values: [sheetRow(entry)] })
      });
      return json({ ok: true, entries: await getEntries(env) });
    }
    if (request.method === 'DELETE') {
      await sheetsRequest(env, `/values/Entries!A${rowNumber}%3AJ${rowNumber}:clear`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      return json({ ok: true, entries: await getEntries(env) });
    }
  }
  throw new ApiError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!origin || origin !== env.FRONTEND_ORIGIN) return json({ ok: false, error: 'Origin not allowed.' }, 403);
    const headers = corsHeaders(origin);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try {
      const response = await handleApi(request, env);
      const resultHeaders = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) resultHeaders.set(key, value);
      return new Response(response.body, { status: response.status, headers: resultHeaders });
    } catch (error) {
      console.error('API request failed:', error instanceof Error ? error.message : 'unknown error');
      const status = error instanceof ApiError ? error.status : 500;
      const message = error instanceof ApiError ? error.message : 'Internal server error.';
      return json({ ok: false, error: message }, status, headers);
    }
  }
};

export class AuthState {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const body = await request.json();
    if (pathname === '/rate-limit') {
      const key = `rate:${body.key}`;
      const now = Date.now();
      const current = await this.state.storage.get(key);
      const record = current && current.resetAt > now ? current : { count: 0, resetAt: now + 15 * 60_000 };
      await this.state.storage.setAlarm(now + 15 * 60_000);
      if (record.count >= 5) return json({ allowed: false });
      record.count++;
      await this.state.storage.put(key, record);
      return json({ allowed: true, remaining: 5 - record.count });
    }
    if (pathname === '/rate-limit/clear') {
      await this.state.storage.delete(`rate:${body.key}`);
      return json({ ok: true });
    }
    if (pathname === '/session/create') {
      await this.state.storage.put(`session:${body.tokenHash}`, {
        csrfHash: body.csrfHash,
        expiresAt: body.expiresAt
      });
      await this.state.storage.setAlarm(Date.now() + 60 * 60_000);
      return json({ ok: true });
    }
    if (pathname === '/session/verify') {
      const record = await this.state.storage.get(`session:${body.tokenHash}`);
      if (!record || record.expiresAt <= Date.now() || !safeEqual(record.csrfHash, body.csrfHash)) {
        return json({ ok: false });
      }
      return json({ ok: true, expiresAt: record.expiresAt });
    }
    if (pathname === '/session/revoke') {
      await this.state.storage.delete(`session:${body.tokenHash}`);
      return json({ ok: true });
    }
    return json({ error: 'Unknown auth state operation.' }, 404);
  }

  async alarm() {
    const now = Date.now();
    const expired = await this.state.storage.list({ prefix: 'session:' });
    for (const [key, session] of expired) {
      if (session.expiresAt <= now) await this.state.storage.delete(key);
    }
    const rates = await this.state.storage.list({ prefix: 'rate:' });
    for (const [key, rate] of rates) {
      if (rate.resetAt <= now) await this.state.storage.delete(key);
    }
    if (expired.size || rates.size) await this.state.storage.setAlarm(now + 60 * 60_000);
  }
}
