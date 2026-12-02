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
const { stripMetadata, stripExistingPhotos } = require('./stripmeta');

const PORT = process.env.PORT || 3000;
const SESSION_DAYS = 7;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// ---------- Database ----------
// Walao eh, SQL again. I not good at this one, you know. Siao liao.
const db = new DatabaseSync(path.join(__dirname, 'swee.db'));
// Old DBs kept plaintext tokens in sessions.token. Wah, now must migrate, so troublesome, I really cannot one leh.
// Drop the table (everyone logs in again). DROP alone only frees the pages, the bytes still sit in free pages
// and the WAL, so zero them with secure_delete, checkpoint the WAL, then VACUUM to rewrite the file. Aiyo so many steps.
if (db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'token'").get()) {
  db.exec('PRAGMA secure_delete = ON');
  db.exec('DROP TABLE sessions');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}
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
    token_hash TEXT PRIMARY KEY,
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

// Old uploads still carry EXIF/GPS from before stripping existed. Clean them once (PRAGMA user_version guard).
// Aiyo, I really not good at touching old data one, but cannot leave the GPS inside lah.
{
  const r = stripExistingPhotos(db);
  if (!r.skipped) console.log(`Metadata migration: cleaned ${r.cleaned} photo(s), ${r.failed} unparseable left as is.`);
}

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  // photos and sessions go too, via ON DELETE CASCADE
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)'),
  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(
    `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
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

// Aiyo, boss, why must I do crypto one... I only know how to chope seats lah. But okay, sha256 only, cannot blame me ah.
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 24 * 3600 * 1000;
  q.insertSession.run(hashToken(token), userId, expires);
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
  req.user = token ? q.sessionUser.get(hashToken(token), Date.now()) || null : null;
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

// Per-IP request throttle for the expensive bcrypt endpoints (counts every request, not only failures).
// Aiyo, cannot add express-rate-limit leh, last time dependency also got conflict. Sibei tiresome, so I
// write my own small one lor. Mark Lee only know act blur, now must do security homework, how to?
const hitBuckets = new Map(); // "name:ip" -> { count, resetAt }
function rateLimit(name, max, windowMs) {
  return (req, res, next) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    let e = hitBuckets.get(key);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + windowMs }; hitBuckets.set(key, e); }
    if (++e.count > max) {
      res.set('Retry-After', String(Math.ceil((e.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many requests. Try again in a few minutes.' });
    }
    next();
  };
}
// Sweep expired entries, otherwise the maps grow forever. Wah, memory leak also must care, cannot tahan.
setInterval(() => {
  const now = Date.now();
  for (const m of [hitBuckets, loginFails]) for (const [k, e] of m) if (e.resetAt <= now) m.delete(k);
}, 5 * 60 * 1000).unref();

// ---------- App ----------
const app = express();
try {
// Behind a reverse proxy every user looks like the proxy's IP, so req.ip (and the limiters) would share one bucket.
// Set TRUST_PROXY to the number of proxy hops (e.g. 1), or a trust-proxy value like "loopback". Off by default,
// because trusting X-Forwarded-For when there is no proxy lets anybody fake their IP. Siao, so troublesome sia.
// "false" or unset = off. Bad value makes app.set throw right at startup (loud, good), not on every request. Aiyo, so many things to check, tahan already.
if (process.env.TRUST_PROXY && process.env.TRUST_PROXY !== 'false') {
  const v = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v);
}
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
// bcrypt is async here (bcrypt.hash / bcrypt.compare), so one slow hash no longer freezes everybody's requests.
// Walao eh, I only know how to make people wait, now ask me make people NOT wait, how can?
app.post('/api/signup', rateLimit('signup', 10, 60 * 60 * 1000), async (req, res, next) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!/^[A-Za-z0-9_.]{3,20}$/.test(username))
      return res.status(400).json({ error: 'Username: 3-20 letters, numbers, _ or .' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    if (q.userByName.get(username)) return res.status(409).json({ error: 'Username already taken.' });

    const hash = await bcrypt.hash(password, 10);
    // somebody may have grabbed the name while we were hashing; check again, don't just crash lah
    if (q.userByName.get(username)) return res.status(409).json({ error: 'Username already taken.' });
    const info = q.insertUser.run(username, hash);
    startSession(req, res, Number(info.lastInsertRowid));
    res.status(201).json({ id: Number(info.lastInsertRowid), username });
  } catch (err) { next(err); }
});

app.post('/api/login', rateLimit('login', 30, LOGIN_WINDOW_MS), async (req, res, next) => {
  try {
    const ip = req.ip;
    const name = String(req.body?.username ?? '').trim();
    // Per-IP only. A global per-username block lets anybody lock the victim out, so cannot do that one lah.
    if (loginBlocked(ip))
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    const user = q.userByName.get(name);
    // always run bcrypt, so response time doesn't reveal whether the username exists
    const match = await bcrypt.compare(String(req.body?.password ?? ''), user ? user.password_hash : DUMMY_HASH);
    if (!user || !match) {
      noteLoginFail(ip);
      return res.status(401).json({ error: 'Wrong username or password.' });
    }
    loginFails.delete(ip);
    startSession(req, res, user.id);
    res.json({ id: user.id, username: user.username });
  } catch (err) { next(err); }
});

app.post('/api/logout', (req, res) => {
  if (req.sessionToken) q.deleteSession.run(hashToken(req.sessionToken));
  clearCookie(req, res);
  res.json({ ok: true });
});

// DELETE ACCOUNT: needs the current password; removes the user, all their photos and all their sessions.
// Walao eh, now must handle people leaving also. Wah, so many things to cover, my head cannot tahan already.
app.delete('/api/account', requireAuth, rateLimit('delete', 30, LOGIN_WINDOW_MS), async (req, res, next) => {
  try {
    // separate bucket from /api/login, so typos here don't lock everybody out of logging in
    const ip = `delete:${req.ip}`;
    if (loginBlocked(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    const user = q.userById.get(req.user.id);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      noteLoginFail(ip);
      // 403, not 401: the client treats 401 as "session expired"
      return res.status(403).json({ error: 'Wrong password.' });
    }
    q.deleteUser.run(user.id);
    clearCookie(req, res);
    res.json({ ok: true });
  } catch (err) { next(err); }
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

    // Strip EXIF/GPS/XMP etc before storing. Aiyo, so many things leak one, privacy sia.
    let clean;
    try {
      clean = stripMetadata(req.file.buffer, realType);
    } catch {
      return res.status(400).json({ error: 'That file is not a valid JPG, PNG, GIF or WebP image.' });
    }

    // The upload streams in asynchronously, so the account may have been deleted (e.g. from another device)
    // since requireAuth ran. Aiyo, check again, else the FOREIGN KEY error throws here and kills the server.
    try {
      if (!q.userById.get(req.user.id)) return res.status(401).json({ error: 'Your account no longer exists.' });
      const info = q.insertPhoto.run(req.user.id, cleanCaption(req.body.caption), realType, clean);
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
