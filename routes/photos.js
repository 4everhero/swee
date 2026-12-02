// Photo routes (CRUD). Wah lan, photos also I must carry. Like carry the whole class group project alone sia.
const express = require('express');
const multer = require('multer');
const { q } = require('../db');
const { requireAuth } = require('../auth');
const { sniffImageType } = require('../images');
const { stripMetadata } = require('../stripmeta');
const { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, ALLOWED_TYPES, CAPTION_MAX } = require('../config');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(), // goes straight to the DB, no disk
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_TYPES.has(file.mimetype)),
});

const publicPhoto = (p, me) => ({
  id: p.id,
  caption: p.caption,
  createdAt: p.created_at,
  userId: p.user_id,
  username: p.username,
  mine: p.user_id === me.id,
  url: `/api/photos/${p.id}/image`,
});

const cleanCaption = (c) => String(c ?? '').trim().slice(0, CAPTION_MAX);

// Owner 404/403 check was copy-pasted in PATCH and DELETE. Aiyo. Now one place lah.
// Returns the photo id if the caller owns it; otherwise already sent the error response and returns null.
function ownedPhotoId(req, res) {
  const id = Number(req.params.id);
  const owner = q.photoOwner.get(id);
  if (!owner) { res.status(404).json({ error: 'Photo not found.' }); return null; }
  if (owner.user_id !== req.user.id) { res.status(403).json({ error: 'Not your photo leh.' }); return null; }
  return id;
}

// READ: everybody's photos (any logged-in user can see)
router.get('/photos', requireAuth, (req, res) => {
  const rows = req.query.mine === '1' ? q.listPhotosByUser.all(req.user.id) : q.listPhotos.all();
  res.json(rows.map((p) => publicPhoto(p, req.user)));
});

// READ: one photo's image bytes (also login-gated, so photos not public to the whole internet)
router.get('/photos/:id/image', requireAuth, (req, res) => {
  const row = q.photoData.get(Number(req.params.id));
  if (!row) return res.status(404).end();
  res.setHeader('Content-Type', row.mime_type);
  // no-cache = browser must revalidate (ETag) each time, so auth is re-checked and deleted photos vanish
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(Buffer.from(row.data));
});

// CREATE: upload
// Upload used to mix inline responses with a try/catch for only half the steps. Aiyo, messy lah.
// Now every failure throws an UploadError and goes through ONE catch. Same messages, same status codes, don't scold me.
class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

router.post('/photos', requireAuth, (req, res) => {
  upload.single('photo')(req, res, (err) => {
    try {
      if (err instanceof multer.MulterError)
        throw new UploadError(400, err.code === 'LIMIT_FILE_SIZE' ? `Photo too big lah, max ${MAX_UPLOAD_MB} MB.` : err.message);
      if (err) throw new UploadError(500, 'Upload failed.'); // (not logged, same as before)
      if (!req.file) throw new UploadError(400, 'Please choose a JPG, PNG, GIF or WebP image.');

      const realType = sniffImageType(req.file.buffer);
      if (!realType) throw new UploadError(400, 'That file is not a valid JPG, PNG, GIF or WebP image.');

      // Strip EXIF/GPS/XMP etc before storing. Aiyo, so many things leak one, privacy sia.
      // Malformed file throws, so it lands in the same invalid-image 400 as the sniff check above.
      let clean;
      try {
        clean = stripMetadata(req.file.buffer, realType);
      } catch {
        throw new UploadError(400, 'That file is not a valid JPG, PNG, GIF or WebP image.');
      }

      // The upload streams in asynchronously, so the account may have been deleted (e.g. from another device)
      // since requireAuth ran. Aiyo, check again, else the FOREIGN KEY error throws here and kills the server.
      if (!q.userById.get(req.user.id)) throw new UploadError(401, 'Your account no longer exists.');
      const info = q.insertPhoto.run(req.user.id, cleanCaption(req.body.caption), realType, clean);
      const meta = q.photoMeta.get(Number(info.lastInsertRowid));
      res.status(201).json(publicPhoto(meta, req.user));
    } catch (e) {
      if (e instanceof UploadError) return res.status(e.status).json({ error: e.message });
      console.error(e); // unexpected (e.g. DB) error: log it, answer generic
      res.status(500).json({ error: 'Upload failed.' });
    }
  });
});

// UPDATE: edit caption (owner only)
router.patch('/photos/:id', requireAuth, (req, res) => {
  const id = ownedPhotoId(req, res);
  if (id === null) return;
  if (typeof req.body?.caption !== 'string') return res.status(400).json({ error: 'Caption must be text.' });
  q.updateCaption.run(cleanCaption(req.body.caption), id);
  res.json(publicPhoto(q.photoMeta.get(id), req.user));
});

// DELETE: owner only
router.delete('/photos/:id', requireAuth, (req, res) => {
  const id = ownedPhotoId(req, res);
  if (id === null) return;
  q.deletePhoto.run(id);
  res.json({ ok: true });
});

module.exports = router;
