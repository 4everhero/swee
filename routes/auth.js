// Auth routes: signup, login, logout, me, delete account.
// Aiyo, again must I write routes... walao, I really not suitable one, but okay lah, copy-paste only.
const express = require('express');
const bcrypt = require('bcryptjs');
const { q } = require('../db');
const { BCRYPT_COST } = require('../config');
const {
  startSession, clearCookie, requireAuth, loginBlocked, noteLoginFail, clearLoginFails, deleteBucketKey,
  rateLimit, hashToken, LOGIN_WINDOW_MS, DUMMY_HASH,
} = require('../auth');

const router = express.Router();

// bcrypt is async here (bcrypt.hash / bcrypt.compare), so one slow hash no longer freezes everybody's requests.
// Walao eh, I only know how to make people wait, now ask me make people NOT wait, how can?
router.post('/signup', rateLimit('signup', 10, 60 * 60 * 1000), async (req, res, next) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!/^[A-Za-z0-9_.]{3,20}$/.test(username))
      return res.status(400).json({ error: 'Username: 3-20 letters, numbers, _ or .' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    if (q.userByName.get(username)) return res.status(409).json({ error: 'Username already taken.' });

    const hash = await bcrypt.hash(password, BCRYPT_COST);
    // somebody may have grabbed the name while we were hashing; check again, don't just crash lah
    if (q.userByName.get(username)) return res.status(409).json({ error: 'Username already taken.' });
    const info = q.insertUser.run(username, hash);
    startSession(req, res, Number(info.lastInsertRowid));
    res.status(201).json({ id: Number(info.lastInsertRowid), username });
  } catch (err) { next(err); }
});

router.post('/login', rateLimit('login', 30, LOGIN_WINDOW_MS), async (req, res, next) => {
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
    clearLoginFails(ip);
    startSession(req, res, user.id);
    res.json({ id: user.id, username: user.username });
  } catch (err) { next(err); }
});

router.post('/logout', (req, res) => {
  if (req.sessionToken) q.deleteSession.run(hashToken(req.sessionToken));
  clearCookie(req, res);
  res.json({ ok: true });
});

// DELETE ACCOUNT: needs the current password; removes the user, all their photos and all their sessions.
// Walao eh, now must handle people leaving also. Wah, so many things to cover, my head cannot tahan already.
router.delete('/account', requireAuth, rateLimit('delete', 30, LOGIN_WINDOW_MS), async (req, res, next) => {
  try {
    // separate bucket from /api/login, so typos here don't lock everybody out of logging in
    const ip = deleteBucketKey(req.ip);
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

router.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not logged in.' });
  res.json(req.user);
});

module.exports = router;
