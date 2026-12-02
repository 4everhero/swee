// Database: schema + prepared statements. Photos live INSIDE the database as BLOBs.
// Wah lan, move the SQL out into its own file also must ah? I not good at this one, you know. Siao liao.
const { DatabaseSync } = require('node:sqlite');
const { DB_PATH } = require('./config');
const { stripExistingPhotos } = require('./stripmeta');

const db = new DatabaseSync(DB_PATH); // default ./swee.db, or SWEE_DB (e.g. ':memory:' for tests)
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

// The same column list + JOIN was copy-pasted 3 times. Aiyo, so lan. Now share one lah.
// Note: never select the BLOB column in list queries, otherwise server sibei heavy.
const PHOTO_META_SQL = `SELECT p.id, p.caption, p.created_at, p.user_id, u.username
     FROM photos p JOIN users u ON u.id = p.user_id`;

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
  listPhotos: db.prepare(`${PHOTO_META_SQL}
     ORDER BY p.created_at DESC, p.id DESC`),
  listPhotosByUser: db.prepare(`${PHOTO_META_SQL}
     WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC`),
  photoMeta: db.prepare(`${PHOTO_META_SQL} WHERE p.id = ?`),
  photoData: db.prepare('SELECT mime_type, data FROM photos WHERE id = ?'),
  photoOwner: db.prepare('SELECT user_id FROM photos WHERE id = ?'),
  updateCaption: db.prepare('UPDATE photos SET caption = ? WHERE id = ?'),
  deletePhoto: db.prepare('DELETE FROM photos WHERE id = ?'),
};

module.exports = { db, q };
