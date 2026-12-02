// Session / cookie helpers, auth middleware and the login rate limiter.
// Aiyo, auth also must I do... password, cookie, bouncer, everything. Cannot tahan already, really.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { q } = require('./db');
const { SESSION_MS, SESSION_SECONDS, BCRYPT_COST } = require('./config');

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

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_MS;
  q.insertSession.run(token, userId, expires);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`
  );
}

function clearCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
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

// Simple in-memory brute-force guard: 10 failed logins per IP per 15 minutes.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginFails = new Map(); // ip -> { count, resetAt }
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST); // equalises timing for unknown usernames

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
function clearLoginFails(ip) {
  loginFails.delete(ip);
}
// Separate bucket for delete-account, so typos there don't lock people out of login. Key format lives here only lah.
const deleteBucketKey = (ip) => `delete:${ip}`;

module.exports = {
  startSession,
  clearCookie,
  loadUser,
  requireAuth,
  loginBlocked,
  noteLoginFail,
  clearLoginFails,
  deleteBucketKey,
  DUMMY_HASH,
};
