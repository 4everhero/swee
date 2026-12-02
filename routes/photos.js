// Photo routes (CRUD). Wah lan, photos also I must carry. Like carry the whole class group project alone sia.
const express = require('express');
const multer = require('multer');
const { q } = require('../db');
const { requireAuth } = require('../auth');
const { sniffImageType } = require('../images');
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
router.post('/photos', requireAuth, (req, res) => {
  upload.single('photo')(req, res, (err) => {
    if (err instanceof multer.MulterError)
      return res.status(400).json({
        error: err.code === 'LIMIT_FILE_SIZE' ? `Photo too big lah, max ${MAX_UPLOAD_MB} MB.` : err.message,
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
