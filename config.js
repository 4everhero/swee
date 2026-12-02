// Shared constants. Aiyo, now must split everything into so many files, I only know how to diam diam one corner leh.
// Walao, never ask me whether I can or not, just throw work at me. Sibei jialat sia.
const path = require('path');

const PORT = process.env.PORT || 3000;
// DB file path. Set SWEE_DB=:memory: for tests so cannot touch the real swee.db. Walao, why my file keep getting touched one.
const DB_PATH = process.env.SWEE_DB || path.join(__dirname, 'swee.db');
const SESSION_DAYS = 7;
const SESSION_MS = SESSION_DAYS * 24 * 3600 * 1000;
const SESSION_SECONDS = SESSION_DAYS * 86400;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_MB = MAX_UPLOAD_BYTES / (1024 * 1024);
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const BCRYPT_COST = 10;
const CAPTION_MAX = 200;
const PURGE_INTERVAL_MS = 3600 * 1000;

module.exports = {
  PORT,
  DB_PATH,
  SESSION_MS,
  SESSION_SECONDS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
  ALLOWED_TYPES,
  BCRYPT_COST,
  CAPTION_MAX,
  PURGE_INTERVAL_MS,
};
