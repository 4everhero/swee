// Strips privacy-leaking metadata (EXIF GPS, XMP, IPTC, comments, timestamps, appended trailers) from uploads.
// No re-encoding, so pixels stay byte-identical, and no dependency needed.
//
// Aiyo... why must I parse binary image formats by hand one? I only know how to sit diam diam
// in the corner leh. Cannot, really cannot. Sibei jialat. But okay lah, I try, don't scold me.
//
// Each stripper takes a Buffer and returns a new Buffer, or throws if the file is malformed.
// Colour profiles (ICC) are kept: they say nothing about where you took the photo.
// EXIF orientation is kept for JPEG, PNG and WebP (as an orientation-only EXIF), else phone photos show sideways.

const zlib = require('node:zlib');

// ---------- Orientation helpers (shared lah, one TIFF layout for all formats) ----------
// t = a TIFF block (starts with II/MM). Returns 1..8, or 1 if cannot find / anything weird.
function readTiffOrientation(t) {
  if (t.length < 8) return 1;
  const le = t.toString('latin1', 0, 2) === 'II';
  if (!le && t.toString('latin1', 0, 2) !== 'MM') return 1;
  const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  try {
    const ifd = u32(4);
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === 0x0112) {
        const v = u16(e + 8);
        return v >= 1 && v <= 8 ? v : 1;
      }
    }
  } catch {
    /* bounds error, just treat as normal orientation lor */
  }
  return 1;
}

// A brand new TIFF block containing ONLY the orientation tag. No GPS inside, confirm can trust me one.
function orientationTiff(orientation) {
  const t = Buffer.alloc(8 + 2 + 12 + 4); // header + count + 1 entry + next-IFD
  t.write('MM', 0, 'latin1');
  t.writeUInt16BE(42, 2);
  t.writeUInt32BE(8, 4);
  t.writeUInt16BE(1, 8);
  t.writeUInt16BE(0x0112, 10);
  t.writeUInt16BE(3, 12); // type SHORT
  t.writeUInt32BE(1, 14); // count
  t.writeUInt16BE(orientation, 18);
  return t;
}

// ---------- JPEG ----------
// Keep APP0 (JFIF), APP14 (Adobe colour transform, else colours go wonky) and APP2 ICC_PROFILE.
// Drop APP1 (EXIF/XMP), other APP2 (MPF, can hide a whole extra image sia), APP3-13, APP15, COM.
// And everything AFTER the real EOI also drop: Motion Photo videos / MPF secondary images with their own GPS.
// To find the real EOI must walk the scan data, walao, cannot simply search for FFD9.
function stripJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('bad jpeg');
  const out = [buf.subarray(0, 2)];
  let orientation = 1;
  let sawScan = false;
  let sawEoi = false;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error('bad jpeg marker');
    while (buf[i + 1] === 0xff) i++; // fill bytes
    const m = buf[i + 1];
    if (m === undefined) throw new Error('truncated jpeg');
    if (m === 0xd9) { // EOI: done, throw away whatever comes after
      out.push(buf.subarray(i, i + 2));
      sawEoi = true;
      break;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > buf.length) throw new Error('truncated jpeg');
    const len = buf.readUInt16BE(i + 2);
    const end = i + 2 + len;
    if (len < 2 || end > buf.length) throw new Error('truncated jpeg');

    if (m === 0xe1 && orientation === 1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      orientation = readTiffOrientation(buf.subarray(i + 10, end));
    }
    const isIcc = m === 0xe2 && buf.toString('latin1', i + 4, i + 16) === 'ICC_PROFILE\0';
    const drop = ((m >= 0xe1 && m <= 0xef && m !== 0xee) || m === 0xfe) && !isIcc;
    if (!drop) out.push(buf.subarray(i, end));
    i = end;

    if (m === 0xda) {
      // Entropy-coded scan data: FF00 is stuffing, FFD0-D7 is restart, any other FFxx is a real marker.
      sawScan = true;
      let j = end;
      while (j < buf.length) {
        if (buf[j] === 0xff && j + 1 < buf.length) {
          const n = buf[j + 1];
          if (n !== 0x00 && !(n >= 0xd0 && n <= 0xd7)) break;
          j += 2;
        } else {
          j++;
        }
      }
      out.push(buf.subarray(end, j));
      i = j; // next marker (more segments for progressive, or EOI), or end of data
    }
  }
  if (!sawScan) throw new Error('jpeg has no image data');
  if (!sawEoi) out.push(Buffer.from([0xff, 0xd9])); // cut off in the scan: browsers still show, just close it properly
  // Orientation-only EXIF goes right after JFIF APP0 if there is one, else straight after SOI.
  if (orientation > 1) {
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), orientationTiff(orientation)]);
    const hdr = Buffer.from([0xff, 0xe1, 0, 0]);
    hdr.writeUInt16BE(payload.length + 2, 2);
    const at = out.length > 1 && out[1][1] === 0xe0 ? 2 : 1;
    out.splice(at, 0, Buffer.concat([hdr, payload]));
  }
  return Buffer.concat(out);
}

// ---------- PNG ----------
// Drop eXIf, tEXt, zTXt, iTXt (XMP lives here), tIME. Keep everything else incl iCCP, chunk CRCs untouched.
// Orientation goes back as a fresh orientation-only eXIf right after IHDR.
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0);
  return Buffer.concat([len, Buffer.from(type, 'latin1'), data, crc]);
}
function stripPng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('bad png');
  const out = [buf.subarray(0, 8)];
  let orientation = 1;
  let sawEnd = false;
  let i = 8;
  while (i < buf.length) {
    if (i + 12 > buf.length) throw new Error('truncated png');
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) throw new Error('truncated png');
    if (type === 'eXIf' && orientation === 1) orientation = readTiffOrientation(buf.subarray(i + 8, i + 8 + len));
    if (!PNG_DROP.has(type)) out.push(buf.subarray(i, end));
    if (type === 'IHDR' && out.length === 2) out.push(null); // placeholder for the orientation chunk
    i = end;
    if (type === 'IEND') { sawEnd = true; break; } // trailing junk after IEND also dropped
  }
  if (!sawEnd) throw new Error('truncated png');
  const ph = out.indexOf(null);
  if (ph < 0) throw new Error('png has no IHDR');
  if (orientation > 1) out[ph] = pngChunk('eXIf', orientationTiff(orientation));
  else out.splice(ph, 1);
  return Buffer.concat(out);
}

// ---------- GIF ----------
// Drop comment extensions (0xFE) and application extensions except the looping ones (NETSCAPE/ANIMEXTS).
// XMP in GIF is an application extension, so it goes too.
// Some GIFs have no 0x3B trailer and browsers still show them, so if data ends at a block boundary just add it.
function stripGif(buf) {
  if (!/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) throw new Error('bad gif');
  if (buf.length < 13) throw new Error('truncated gif');
  const skipSubBlocks = (p) => {
    while (true) {
      if (p >= buf.length) throw new Error('truncated gif');
      const n = buf[p];
      p += 1 + n;
      if (n === 0) return p;
    }
  };
  const out = [];
  let i = 13;
  if (buf[10] & 0x80) i += 3 * (1 << ((buf[10] & 7) + 1)); // global colour table
  if (i > buf.length) throw new Error('truncated gif');
  out.push(buf.subarray(0, i));
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) break; // trailer; anything after it is dropped
    if (b === 0x21) {
      if (i + 1 >= buf.length) throw new Error('truncated gif');
      const label = buf[i + 1];
      const end = skipSubBlocks(i + 2);
      let keep = true;
      if (label === 0xfe) keep = false;
      else if (label === 0xff) {
        const id = buf.toString('latin1', i + 3, i + 14);
        keep = id === 'NETSCAPE2.0' || id === 'ANIMEXTS1.0';
      }
      if (keep) out.push(buf.subarray(i, end));
      i = end;
    } else if (b === 0x2c) {
      if (i + 10 > buf.length) throw new Error('truncated gif');
      let p = i + 10;
      if (buf[i + 9] & 0x80) p += 3 * (1 << ((buf[i + 9] & 7) + 1)); // local colour table
      p += 1; // LZW min code size
      const end = skipSubBlocks(p);
      out.push(buf.subarray(i, end));
      i = end;
    } else {
      throw new Error('bad gif block');
    }
  }
  out.push(Buffer.from([0x3b]));
  return Buffer.concat(out);
}

// ---------- WebP ----------
// Drop EXIF and XMP chunks, clear their VP8X flags, fix up the RIFF size. ICCP is kept (flag stays as is).
// Orientation comes back as an orientation-only EXIF chunk; EXIF only legal when VP8X exists, which it
// always does if the file had EXIF in the first place.
function stripWebp(buf) {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') throw new Error('bad webp');
  const riffEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  const chunks = [];
  let orientation = 1;
  let vp8xIdx = -1;
  let i = 12;
  while (i + 8 <= riffEnd) {
    const type = buf.toString('latin1', i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (end > buf.length) throw new Error('truncated webp');
    if (type === 'EXIF' && orientation === 1) {
      let t = buf.subarray(i + 8, i + 8 + len);
      if (t.toString('latin1', 0, 6) === 'Exif\0\0') t = t.subarray(6); // some encoders add this prefix
      orientation = readTiffOrientation(t);
    }
    if (type !== 'EXIF' && type !== 'XMP ') {
      let c = buf.subarray(i, end);
      if (type === 'VP8X') {
        c = Buffer.from(c);
        c[8] &= ~(0x08 | 0x04); // EXIF, XMP flag bits
        vp8xIdx = chunks.length;
      }
      chunks.push(c);
    }
    i = end;
  }
  if (orientation > 1 && vp8xIdx >= 0) {
    const t = orientationTiff(orientation);
    const h = Buffer.alloc(8);
    h.write('EXIF', 0, 'latin1');
    h.writeUInt32LE(t.length, 4);
    chunks.push(Buffer.concat([h, t])); // 26 bytes, even, so no pad needed
    chunks[vp8xIdx][8] |= 0x08;
  }
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

const STRIPPERS = { 'image/jpeg': stripJpeg, 'image/png': stripPng, 'image/gif': stripGif, 'image/webp': stripWebp };

// Returns cleaned Buffer, or throws if the file is malformed (caller should reject the upload).
function stripMetadata(buf, mime) {
  const fn = STRIPPERS[mime];
  if (!fn) throw new Error('unsupported type');
  return fn(buf);
}

// ---------- One-time clean-up of photos uploaded BEFORE stripping existed ----------
// Guarded by PRAGMA user_version so it runs once only. Photos that cannot be parsed are left alone and logged
// (user_version still bumps, else we nag forever). Aiyo, wish I never have to touch the old data one.
const STRIP_MIGRATION_VERSION = 1;
function stripExistingPhotos(db, log = console.log) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version >= STRIP_MIGRATION_VERSION) return { skipped: true, cleaned: 0, failed: 0 };
  const ids = db.prepare('SELECT id FROM photos').all().map((r) => r.id);
  const get = db.prepare('SELECT mime_type, data FROM photos WHERE id = ?');
  const set = db.prepare('UPDATE photos SET data = ? WHERE id = ?');
  let cleaned = 0;
  let failed = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) { // one row at a time so we never hold every photo in memory
      const row = get.get(id);
      const old = Buffer.from(row.data);
      try {
        const next = stripMetadata(old, row.mime_type);
        if (!next.equals(old)) { set.run(next, id); cleaned++; }
      } catch {
        failed++;
        log(`[strip-migration] photo ${id}: cannot parse, left as is`);
      }
    }
    db.exec(`PRAGMA user_version = ${STRIP_MIGRATION_VERSION}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { skipped: false, cleaned, failed };
}

module.exports = { stripMetadata, stripExistingPhotos };
