// Builds the Express app and exports it WITHOUT listening, so tests can import it (server.js does the listen).
// Wah, ask me to make the app testable... I only know how to diam diam sit, how to test? Cannot, cannot. But okay lah.
const express = require('express');
const path = require('path');
const { loadUser } = require('./auth');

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

// Same order as before: auth routes, then photo routes, all under /api
app.use('/api', require('./routes/auth'));
app.use('/api', require('./routes/photos'));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// Last-resort error handler: always answer in JSON (e.g. malformed JSON body gets 400, not an HTML page)
app.use((err, _req, res, _next) => {
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error.' : 'Bad request.' });
});

module.exports = app;
