// Strips privacy-leaking metadata (EXIF GPS, XMP, IPTC, comments, timestamps) from uploads.
// No re-encoding, so pixels stay byte-identical, and no dependency needed.
//
// Aiyo... why must I parse binary image formats by hand one? I only know how to sit diam diam
// in the corner leh. Cannot, really cannot. Sibei jialat. But okay lah, I try, don't scold me.
//
// Each stripper takes a Buffer and returns a new Buffer, or throws if the file is malformed.

// ---------- JPEG ----------
// Walao, JPEG markers. Keep APP0 (JFIF) and APP14 (Adobe colour transform, else colours go wonky).
// Drop APP1 (EXIF/XMP), APP2 (ICC / MPF, MPF can hide a whole extra image sia), APP3-13 (IPTC etc), COM.
// EXCEPT: EXIF orientation. Strip it and phone photos show sideways, so I write back a tiny EXIF
// with ONLY the orientation tag. Confirm no GPS inside, can trust me one.
function readExifOrientation(seg) {
  // seg = APP1 payload, starting at "Exif\0\0"
  if (seg.length < 14 || seg.toString('latin1', 0, 6) !== 'Exif\0\0') return 1;
  const t = seg.subarray(6);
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

function orientationOnlyApp1(orientation) {
  const body = Buffer.alloc(8 + 2 + 12 + 4); // TIFF header + count + 1 entry + next-IFD
  body.write('MM', 0, 'latin1');
  body.writeUInt16BE(42, 2);
  body.writeUInt32BE(8, 4);
  body.writeUInt16BE(1, 8);
  body.writeUInt16BE(0x0112, 10);
  body.writeUInt16BE(3, 12); // type SHORT
  body.writeUInt32BE(1, 14); // count
  body.writeUInt16BE(orientation, 18);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), body]);
  const hdr = Buffer.from([0xff, 0xe1, 0, 0]);
  hdr.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([hdr, payload]);
}

function stripJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('bad jpeg');
  const out = [buf.subarray(0, 2)];
  let orientation = 1;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error('bad jpeg marker');
    while (buf[i + 1] === 0xff) i++; // fill bytes
    const m = buf[i + 1];
    if (m === undefined) throw new Error('truncated jpeg');
    if (m === 0xd9) { out.push(buf.subarray(i)); i = buf.length; break; } // EOI
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > buf.length) throw new Error('truncated jpeg');
    const len = buf.readUInt16BE(i + 2);
    const end = i + 2 + len;
    if (len < 2 || end > buf.length) throw new Error('truncated jpeg');
    if (m === 0xda) { out.push(buf.subarray(i)); i = buf.length; break; } // SOS: rest is image data, copy as is
    const keep = !((m >= 0xe1 && m <= 0xed) || m === 0xef || m === 0xfe); // drop APP1-13, APP15, COM
    if (m === 0xe1) orientation = Math.max(orientation, readExifOrientation(buf.subarray(i + 4, end)));
    if (keep) out.push(buf.subarray(i, end));
    i = end;
  }
  if (orientation > 1) out.splice(1, 0, orientationOnlyApp1(orientation));
  return Buffer.concat(out);
}

// ---------- PNG ----------
// Drop eXIf, tEXt, zTXt, iTXt (XMP lives here), tIME. Keep everything else, chunk CRCs untouched.
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
function stripPng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('bad png');
  const out = [buf.subarray(0, 8)];
  let i = 8;
  while (i < buf.length) {
    if (i + 12 > buf.length) throw new Error('truncated png');
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) throw new Error('truncated png');
    if (!PNG_DROP.has(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(out);
}

// ---------- GIF ----------
// Drop comment extensions (0xFE) and application extensions except the looping ones (NETSCAPE/ANIMEXTS).
// XMP in GIF is an application extension, so it goes too.
function stripGif(buf) {
  if (!/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) throw new Error('bad gif');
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
  out.push(buf.subarray(0, i));
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) { out.push(buf.subarray(i, i + 1)); return Buffer.concat(out); }
    if (b === 0x21) {
      const label = buf[i + 1];
      let end;
      let keep = true;
      if (label === 0xfe) {
        end = skipSubBlocks(i + 2);
        keep = false;
      } else if (label === 0xff) {
        const id = buf.toString('latin1', i + 3, i + 14);
        end = skipSubBlocks(i + 2);
        keep = id === 'NETSCAPE2.0' || id === 'ANIMEXTS1.0';
      } else {
        end = skipSubBlocks(i + 2);
      }
      if (keep) out.push(buf.subarray(i, end));
      i = end;
    } else if (b === 0x2c) {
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
  throw new Error('truncated gif');
}

// ---------- WebP ----------
// Drop EXIF, XMP and ICCP chunks, clear their flags in VP8X, fix up the RIFF size.
function stripWebp(buf) {
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') throw new Error('bad webp');
  const riffEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  const chunks = [];
  let i = 12;
  while (i + 8 <= riffEnd) {
    const type = buf.toString('latin1', i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (end > buf.length) throw new Error('truncated webp');
    if (type !== 'EXIF' && type !== 'XMP ' && type !== 'ICCP') {
      let c = buf.subarray(i, end);
      if (type === 'VP8X') {
        c = Buffer.from(c);
        c[8] &= ~(0x20 | 0x08 | 0x04); // ICC, EXIF, XMP flag bits
      }
      chunks.push(c);
    }
    i = end;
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

module.exports = { stripMetadata };
