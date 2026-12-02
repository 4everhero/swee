// Swee server: Express + built-in SQLite (node:sqlite). Photos live INSIDE the database as BLOBs.
//
// Aiyo... wah lan, why must I write the whole backend one? I only know how to diam diam sit in the corner leh.
// Cannot, cannot, really cannot. But okay lah, sibei jialat but I try.

const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const SESSION_DAYS = 7;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// ---------- Database ----------
// Walao eh, SQL again. I not good at this one, you know. Siao liao.
const db = new DatabaseSync(path.join(__dirname, 'swee.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    caption    TEXT NOT NULL DEFAULT '',
    mime_type  TEXT NOT NULL,
    data       BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_photos_created ON photos(created_at DESC);
`);

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  // photos and sessions go too, via ON DELETE CASCADE
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(
    `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ?`
  ),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

  insertPhoto: db.prepare('INSERT INTO photos (user_id, caption, mime_type, data) VALUES (?, ?, ?, ?)'),
  // Note: never select the BLOB column in list queries, otherwise server sibei heavy.
  listPhotos: db.prepare(
    `SELECT p.id, p.caption, p.created_at, p.user_id, u.username
     FROM photos p JOIN users u ON u.id = p.user_id
     ORDER BY p.created_at DESC, p.id DESC`
  ),
  listPhotosByUser: db.prepare(
    `SELECT p.id, p.caption, p.created_at, p.user_id, u.username
     FROM photos p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC`
  ),
  photoMeta: db.prepare(
    `SELECT p.id, p.caption, p.created_at, p.user_id, u.username
     FROM photos p JOIN users u ON u.id = p.user_id WHERE p.id = ?`
  ),
  photoData: db.prepare('SELECT mime_type, data FROM photos WHERE id = ?'),
  photoOwner: db.prepare('SELECT user_id FROM photos WHERE id = ?'),
  updateCaption: db.prepare('UPDATE photos SET caption = ? WHERE id = ?'),
  deletePhoto: db.prepare('DELETE FROM photos WHERE id = ?'),
};

// ---------- Helpers ----------
const SESSION_COOKIE = 'swee_sid';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // malformed %-escape in someone's cookie: ignore that cookie, don't crash the request
    }
  }
  return out;
}

// Secure cookie only when request really came over HTTPS (req.secure, which honours TRUST_PROXY),
// or when forced with COOKIE_SECURE=1. Plain http://localhost dev must keep working, so never unconditional.
// Aiyo, so many flags, I just want to diam diam stay at home leh... but security people say must do.
const cookieSecure = (req) => req.secure || process.env.COOKIE_SECURE === '1';

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 24 * 3600 * 1000;
  q.insertSession.run(token, userId, expires);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${cookieSecure(req) ? '; Secure' : ''}`
  );
}

function clearCookie(req, res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${cookieSecure(req) ? '; Secure' : ''}`
  );
}

// Attach req.user if cookie valid.
function loadUser(req, _res, next) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  req.sessionToken = token;
  req.user = token ? q.sessionUser.get(token, Date.now()) || null : null;
  next();
}

// Everything photo-related is for logged-in users only. No login, no entry. Like club bouncer lah.
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
  next();
}

const publicPhoto = (p, me) => ({
  id: p.id,
  caption: p.caption,
  createdAt: p.created_at,
  userId: p.user_id,
  username: p.username,
  mine: p.user_id === me.id,
  url: `/api/photos/${p.id}/image`,
});

const cleanCaption = (c) => String(c ?? '').trim().slice(0, 200);

// Check the real file signature; the client-declared mimetype can say anything.
function sniffImageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  const head = buf.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// Simple in-memory brute-force guard: 10 failed logins per IP per 15 minutes.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginFails = new Map(); // ip -> { count, resetAt }
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // equalises timing for unknown usernames

function loginBlocked(ip) {
  const e = loginFails.get(ip);
  if (!e) return false;
  if (e.resetAt <= Date.now()) { loginFails.delete(ip); return false; }
  return e.count >= LOGIN_MAX_FAILS;
}
function noteLoginFail(ip) {
  const e = loginFails.get(ip);
  if (!e || e.resetAt <= Date.now()) loginFails.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  else e.count++;
}

// ---------- App ----------
const app = express();
// Set TRUST_PROXY (e.g. 1) when behind a TLS-terminating reverse proxy, so req.secure is right.
// Unset/empty/'false' = off. Bad value = Express throws, so exit at startup lah, not fail every request. Aiyo.
try {
if (process.env.TRUST_PROXY && process.env.TRUST_PROXY !== 'false') { const v = process.env.TRUST_PROXY; app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v); }
} catch (err) {
  console.error(`Invalid TRUST_PROXY value "${process.env.TRUST_PROXY}": ${err.message}`);
  process.exit(1);
}

// Security headers. Wah, helmet one more dependency I cannot handle lor, so I write by hand. Sorry ah.
// No inline <script>/<style> elements in the app; JS only sets styles via CSSOM, which style-src 'self' allows.
// img-src needs blob: and data: for upload previews and the data: favicon.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
// HSTS only over HTTPS (browsers ignore it on http anyway, but keep it clean)
app.use((req, res, next) => {
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// Origin check on state-changing requests: if browser sends Origin, it must match our own Host.
// Requests with no Origin (curl, same-origin older browsers) pass; SameSite=Lax still covers those.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin) {
    // Behind a proxy that rewrites Host (nginx default), real host is in X-Forwarded-Host, but ONLY trust it
    // when TRUST_PROXY is on. Compare lowercase, host+port. Walao, so many cases, I only want to sit corner lah.
    let host = String(req.headers.host || '');
    if (app.get('trust proxy') && req.headers['x-forwarded-host']) {
      host = String(req.headers['x-forwarded-host']).split(',')[0].trim();
    }
    let ok = false;
    try {
      const o = new URL(origin);
      ok = o.host.toLowerCase() === new URL(`${o.protocol}//${host}`).host.toLowerCase();
    } catch { /* "null", garbage origin or garbage host: reject */ }
    if (!ok) return res.status(403).json({ error: 'Cross-origin request blocked.' });
  }
  next();
});

app.use(express.json());
app.use(loadUser);
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(), // goes straight to the DB, no disk
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_TYPES.has(file.mimetype)),
});

// ----- Auth -----
app.post('/api/signup', (req, res) => {
  const username = String(req.body.username ?? '').trim();
  const password = String(req.body.password ?? '');
  if (!/^[A-Za-z0-9_.]{3,20}$/.test(username))
    return res.status(400).json({ error: 'Username: 3-20 letters, numbers, _ or .' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  if (q.userByName.get(username)) return res.status(409).json({ error: 'Username already taken.' });

  const info = q.insertUser.run(username, bcrypt.hashSync(password, 10));
  startSession(req, res, Number(info.lastInsertRowid));
  res.status(201).json({ id: Number(info.lastInsertRowid), username });
});

app.post('/api/login', (req, res) => {
  const ip = req.ip;
  if (loginBlocked(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const user = q.userByName.get(String(req.body?.username ?? '').trim());
  // always run bcrypt, so response time doesn't reveal whether the username exists
  const match = bcrypt.compareSync(String(req.body?.password ?? ''), user ? user.password_hash : DUMMY_HASH);
  if (!user || !match) {
    noteLoginFail(ip);
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  loginFails.delete(ip);
  startSession(req, res, user.id);
  res.json({ id: user.id, username: user.username });
});

app.post('/api/logout', (req, res) => {
  if (req.sessionToken) q.deleteSession.run(req.sessionToken);
  clearCookie(req, res);
  res.json({ ok: true });
});

// DELETE ACCOUNT: needs the current password; removes the user, all their photos and all their sessions.
// Walao eh, now must handle people leaving also. Wah, so many things to cover, my head cannot tahan already.
app.delete('/api/account', requireAuth, (req, res) => {
  // separate bucket from /api/login, so typos here don't lock everybody out of logging in
  const ip = `delete:${req.ip}`;
  if (loginBlocked(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const user = q.userById.get(req.user.id);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    noteLoginFail(ip);
    // 403, not 401: the client treats 401 as "session expired"
    return res.status(403).json({ error: 'Wrong password.' });
  }
  q.deleteUser.run(user.id);
  clearCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not logged in.' });
  res.json(req.user);
});

// ----- Photos (CRUD) -----
// READ: everybody's photos (any logged-in user can see)
app.get('/api/photos', requireAuth, (req, res) => {
  const rows = req.query.mine === '1' ? q.listPhotosByUser.all(req.user.id) : q.listPhotos.all();
  res.json(rows.map((p) => publicPhoto(p, req.user)));
});

// READ: one photo's image bytes (also login-gated, so photos not public to the whole internet)
app.get('/api/photos/:id/image', requireAuth, (req, res) => {
  const row = q.photoData.get(Number(req.params.id));
  if (!row) return res.status(404).end();
  res.setHeader('Content-Type', row.mime_type);
  // no-cache = browser must revalidate (ETag) each time, so auth is re-checked and deleted photos vanish
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(Buffer.from(row.data));
});

// CREATE: upload
app.post('/api/photos', requireAuth, (req, res) => {
  upload.single('photo')(req, res, (err) => {
    if (err instanceof multer.MulterError)
      return res.status(400).json({
        error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo too big lah, max 8 MB.' : err.message,
      });
    if (err) return res.status(500).json({ error: 'Upload failed.' });
    if (!req.file) return res.status(400).json({ error: 'Please choose a JPG, PNG, GIF or WebP image.' });

    const realType = sniffImageType(req.file.buffer);
    if (!realType) return res.status(400).json({ error: 'That file is not a valid JPG, PNG, GIF or WebP image.' });

    // The upload streams in asynchronously, so the account may have been deleted (e.g. from another device)
    // since requireAuth ran. Aiyo, check again, else the FOREIGN KEY error throws here and kills the server.
    try {
      if (!q.userById.get(req.user.id)) return res.status(401).json({ error: 'Your account no longer exists.' });
      const info = q.insertPhoto.run(req.user.id, cleanCaption(req.body.caption), realType, req.file.buffer);
      const meta = q.photoMeta.get(Number(info.lastInsertRowid));
      res.status(201).json(publicPhoto(meta, req.user));
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Upload failed.' });
    }
  });
});

// UPDATE: edit caption (owner only)
app.patch('/api/photos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const owner = q.photoOwner.get(id);
  if (!owner) return res.status(404).json({ error: 'Photo not found.' });
  if (owner.user_id !== req.user.id) return res.status(403).json({ error: 'Not your photo leh.' });
  if (typeof req.body?.caption !== 'string') return res.status(400).json({ error: 'Caption must be text.' });
  q.updateCaption.run(cleanCaption(req.body.caption), id);
  res.json(publicPhoto(q.photoMeta.get(id), req.user));
});

// DELETE: owner only
app.delete('/api/photos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const owner = q.photoOwner.get(id);
  if (!owner) return res.status(404).json({ error: 'Photo not found.' });
  if (owner.user_id !== req.user.id) return res.status(403).json({ error: 'Not your photo leh.' });
  q.deletePhoto.run(id);
  res.json({ ok: true });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// Last-resort error handler: always answer in JSON (e.g. malformed JSON body gets 400, not an HTML page)
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error.' : 'Bad request.' });
});

setInterval(() => q.purgeSessions.run(Date.now()), 3600 * 1000).unref();
q.purgeSessions.run(Date.now());

app.listen(PORT, () => {
  console.log(`Swee running at http://localhost:${PORT}  (finally can rest liao)`);
});
