// Tests for stripmeta.js. Run: npm run test:strip   (node:test, no dependency)
//
// Aiyo, why I must write test also? Already write the code liao, still want to prove it works.
// Walao. Sibei tired leh, but okay lah, fixtures all built in code so no big binary files lying around.

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { stripMetadata, stripExistingPhotos } = require('../stripmeta');

const SECRETS = /SECRET|GPSLAT|XMP Data/;
const leaks = (b) => SECRETS.test(b.toString('latin1'));

// ---------- fixture builders ----------
function tiff(orientation, extra = 'GPSLAT1.3521N SECRETLOC') {
  const t = Buffer.alloc(8 + 2 + 12 + 4);
  t.write('II', 0); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(1, 8); t.writeUInt16LE(0x112, 10); t.writeUInt16LE(3, 12); t.writeUInt32LE(1, 14); t.writeUInt16LE(orientation, 18);
  return Buffer.concat([t, Buffer.from(extra)]);
}
const jseg = (m, p) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(p.length + 2, 2); return Buffer.concat([h, p]); };
const SOS = jseg(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
const ICC = Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1]), Buffer.from('FAKEICCDATA')]);
// scan data with FF00 stuffing, an RST marker and a fake-looking FFD9 inside stuffing context (FF00 D9 is NOT an EOI)
const SCAN1 = Buffer.from([1, 2, 0xff, 0x00, 0xd9, 3, 0xff, 0xd0, 4, 5]);
const SCAN2 = Buffer.from([9, 8, 0xff, 0x00, 7]);
const EOI = Buffer.from([0xff, 0xd9]);
const SOI = Buffer.from([0xff, 0xd8]);
const JFIF = jseg(0xe0, Buffer.from('JFIF\0\1\1\0\0\1\0\1\0\0'));

function baseJpeg(trailer = Buffer.alloc(0)) {
  return Buffer.concat([
    SOI, JFIF,
    jseg(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff(6)])),
    jseg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0SECRETXMP')),
    jseg(0xe2, ICC),
    jseg(0xe2, Buffer.from('MPF\0SECRETMPF')),
    jseg(0xed, Buffer.from('Photoshop 3.0\0SECRETIPTC')),
    jseg(0xfe, Buffer.from('SECRETCOMMENT')),
    jseg(0xdb, Buffer.alloc(65, 1)),
    SOS, SCAN1, EOI, trailer,
  ]);
}

const crc = (t, d) => { const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(t), d])) >>> 0); return c; };
function pchunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); return Buffer.concat([l, Buffer.from(t), d, crc(t, d)]); }
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngChunks(buf) {
  const r = []; let i = 8;
  while (i < buf.length) { const len = buf.readUInt32BE(i); r.push({ type: buf.toString('latin1', i + 4, i + 8), data: buf.subarray(i + 8, i + 8 + len), crc: buf.subarray(i + 8 + len, i + 12 + len) }); i += 12 + len; }
  return r;
}

function wc(t, b) { const h = Buffer.alloc(8); h.write(t, 0); h.writeUInt32LE(b.length, 4); return Buffer.concat([h, b, b.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); }
function webp(chunks) {
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]);
  const h = Buffer.alloc(8); h.write('RIFF'); h.writeUInt32LE(body.length, 4);
  return Buffer.concat([h, body]);
}
function webpChunks(buf) {
  const r = []; let i = 12;
  while (i + 8 <= buf.length) { const len = buf.readUInt32LE(i + 4); r.push({ type: buf.toString('latin1', i, i + 4), data: buf.subarray(i + 8, i + 8 + len) }); i += 8 + len + (len & 1); }
  return r;
}

function gif({ trailer = true, anim = false } = {}) {
  return Buffer.concat([
    Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]),
    anim ? Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0])]) : Buffer.alloc(0),
    Buffer.from([0x21, 0xfe, 6]), Buffer.from('SECRET'), Buffer.from([0]),
    Buffer.from([0x21, 0xff, 11]), Buffer.from('XMP DataXMP'), Buffer.from([3, 1, 2, 3, 0]),
    Buffer.from([0x21, 0xf9, 4, 0, 5, 0, 0, 0]), // graphic control (animation delay), must survive
    Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]),
    anim ? Buffer.concat([Buffer.from([0x21, 0xf9, 4, 0, 5, 0, 0, 0]), Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0])]) : Buffer.alloc(0),
    trailer ? Buffer.from([0x3b]) : Buffer.alloc(0),
  ]);
}

// ---------- JPEG ----------
test('jpeg: strips EXIF/XMP/IPTC/MPF/comment and a second JPEG with GPS appended after EOI', () => {
  const second = Buffer.concat([SOI, jseg(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff(1, 'GPSLAT SECRETSECOND')])), SOS, SCAN2, EOI]);
  const input = baseJpeg(Buffer.concat([second, Buffer.from('SECRETVIDEOTRAILER')]));
  assert.ok(leaks(input));
  const out = stripMetadata(input, 'image/jpeg');
  assert.equal(leaks(out), false);
  assert.deepEqual(out.subarray(out.length - 2), EOI, 'ends at the real EOI');
  assert.ok(out.includes(SCAN1), 'scan data intact');
  assert.equal(out.includes(Buffer.from('MPF\0')), false);
});

test('jpeg: keeps ICC profile, JFIF, and orientation-only EXIF placed after APP0', () => {
  const out = stripMetadata(baseJpeg(), 'image/jpeg');
  assert.ok(out.includes(ICC), 'ICC kept');
  assert.deepEqual(out.subarray(0, 2), SOI);
  assert.deepEqual(out.subarray(2, 2 + JFIF.length), JFIF, 'APP0 comes first');
  const app1 = out.subarray(2 + JFIF.length);
  assert.deepEqual(app1.subarray(0, 2), Buffer.from([0xff, 0xe1]));
  assert.equal(app1.toString('latin1', 4, 10), 'Exif\0\0');
  assert.equal(app1.readUInt16BE(2), 2 + 6 + 26, 'only the orientation tag, no extra');
  assert.equal(app1.readUInt16BE(6 + 4 + 18), 6, 'orientation 6 kept');
});

test('jpeg: no orientation tag => no EXIF written; orientation 1 => none either', () => {
  const plain = Buffer.concat([SOI, JFIF, SOS, SCAN1, EOI]);
  assert.deepEqual(stripMetadata(plain, 'image/jpeg'), plain);
});

test('jpeg: progressive (multiple scans, DHT between, restart markers, stuffing) walked to the true EOI', () => {
  const prog = Buffer.concat([SOI, jseg(0xc2, Buffer.alloc(10, 2)), SOS, SCAN1, jseg(0xc4, Buffer.alloc(8, 3)), jseg(0xda, Buffer.from([1, 1, 0, 1, 5, 0])), SCAN2, EOI, Buffer.from('SECRETAFTER')]);
  const out = stripMetadata(prog, 'image/jpeg');
  assert.deepEqual(out, prog.subarray(0, prog.length - 'SECRETAFTER'.length));
});

test('jpeg: truncated in headers is rejected, truncated in scan data is closed with EOI', () => {
  assert.throws(() => stripMetadata(baseJpeg().subarray(0, 50), 'image/jpeg'));
  assert.throws(() => stripMetadata(Buffer.from([0xff, 0xd8]), 'image/jpeg'));
  assert.throws(() => stripMetadata(Buffer.from('not a jpeg'), 'image/jpeg'));
  const cut = Buffer.concat([SOI, JFIF, SOS, Buffer.from([1, 2, 3])]);
  const out = stripMetadata(cut, 'image/jpeg');
  assert.deepEqual(out.subarray(out.length - 2), EOI);
});

// ---------- PNG / APNG ----------
function apng(extra = []) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const fctl = Buffer.alloc(26); fctl.writeUInt32BE(1, 4); fctl.writeUInt32BE(1, 8); fctl.writeUInt16BE(1, 20); fctl.writeUInt16BE(10, 22);
  return Buffer.concat([
    PNG_SIG, pchunk('IHDR', ihdr),
    pchunk('iCCP', Buffer.from('prof\0\0FAKEICC')),
    pchunk('tEXt', Buffer.from('Comment\0SECRETPNG')),
    pchunk('eXIf', tiff(8)),
    pchunk('tIME', Buffer.alloc(7)),
    pchunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0SECRETXMP')),
    pchunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
    pchunk('fcTL', fctl),
    pchunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
    pchunk('fcTL', fctl),
    pchunk('fdAT', Buffer.from([0, 0, 0, 2, 1, 2, 3])),
    ...extra,
    pchunk('IEND', Buffer.alloc(0)),
    Buffer.from('SECRETAFTERIEND'),
  ]);
}

test('png/apng: strips text/exif/time/xmp and junk after IEND, keeps iCCP + animation chunks, orientation-only eXIf with valid CRC', () => {
  const input = apng();
  assert.ok(leaks(input));
  const out = stripMetadata(input, 'image/png');
  assert.equal(leaks(out), false);
  const chunks = pngChunks(out);
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'eXIf', 'iCCP', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND']);
  const exif = chunks[1];
  assert.equal(exif.data.length, 26);
  assert.deepEqual(exif.crc, crc('eXIf', exif.data), 'CRC valid');
  assert.equal(exif.data.readUInt16BE(18), 8);
});

test('png: no orientation => no eXIf; truncated / missing IEND rejected', () => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const plain = Buffer.concat([PNG_SIG, pchunk('IHDR', ihdr), pchunk('tEXt', Buffer.from('a\0SECRET')), pchunk('IDAT', Buffer.from([1, 2])), pchunk('IEND', Buffer.alloc(0))]);
  assert.deepEqual(pngChunks(stripMetadata(plain, 'image/png')).map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);
  assert.throws(() => stripMetadata(plain.subarray(0, plain.length - 5), 'image/png'));
  assert.throws(() => stripMetadata(plain.subarray(0, 30), 'image/png'));
});

// ---------- GIF ----------
test('gif: animated keeps NETSCAPE loop + frames + delays, drops comment and XMP', () => {
  const out = stripMetadata(gif({ anim: true }), 'image/gif');
  assert.equal(leaks(out), false);
  assert.ok(out.includes(Buffer.from('NETSCAPE2.0')));
  assert.equal(out.filter((b) => b === 0x2c).length >= 2, true);
  assert.equal(out.includes(Buffer.from([0x21, 0xf9, 4, 0, 5, 0, 0, 0])), true);
  assert.equal(out[out.length - 1], 0x3b);
});

test('gif: missing trailer is accepted and trailer appended; trailing junk after trailer dropped; mid-block truncation rejected', () => {
  const noTrailer = stripMetadata(gif({ trailer: false }), 'image/gif');
  assert.equal(noTrailer[noTrailer.length - 1], 0x3b);
  const junk = stripMetadata(Buffer.concat([gif(), Buffer.from('SECRETJUNK')]), 'image/gif');
  assert.equal(leaks(junk), false);
  assert.throws(() => stripMetadata(gif().subarray(0, 30), 'image/gif'));
  assert.throws(() => stripMetadata(Buffer.from('GIF89a'), 'image/gif'));
});

// ---------- WebP ----------
test('webp: animated keeps ICCP/ANIM/ANMF, drops EXIF/XMP, writes orientation-only EXIF, flags + RIFF size consistent', () => {
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x20 | 0x10 | 0x08 | 0x04 | 0x02; // ICC, alpha, EXIF, XMP, anim
  const input = webp([
    wc('VP8X', vp8x), wc('ICCP', Buffer.from('FAKEICC')), wc('ANIM', Buffer.alloc(6)),
    wc('ANMF', Buffer.alloc(24, 7)),
    wc('EXIF', Buffer.concat([Buffer.from('Exif\0\0'), tiff(6)])),
    wc('XMP ', Buffer.from('SECRETWEBPXMP')),
  ]);
  assert.ok(leaks(input));
  const out = stripMetadata(input, 'image/webp');
  assert.equal(leaks(out), false);
  assert.equal(out.readUInt32LE(4), out.length - 8, 'RIFF size right');
  const cs = webpChunks(out);
  assert.deepEqual(cs.map((c) => c.type), ['VP8X', 'ICCP', 'ANIM', 'ANMF', 'EXIF']);
  assert.equal(cs[0].data[0], 0x20 | 0x10 | 0x08 | 0x02, 'XMP flag cleared, ICC/alpha/EXIF/anim kept');
  assert.equal(cs[4].data.length, 26);
  assert.equal(cs[4].data.readUInt16BE(18), 6);
});

test('webp: no orientation => EXIF flag cleared and no EXIF chunk; simple (no VP8X) webp passes; truncated rejected', () => {
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x08;
  const noOri = stripMetadata(webp([wc('VP8X', vp8x), wc('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])), wc('EXIF', tiff(1))]), 'image/webp');
  assert.equal(leaks(noOri), false);
  assert.deepEqual(webpChunks(noOri).map((c) => c.type), ['VP8X', 'VP8L']);
  assert.equal(webpChunks(noOri)[0].data[0] & 0x0c, 0);
  const simple = webp([wc('VP8L', Buffer.from([0x2f, 0, 0, 0, 0]))]);
  assert.deepEqual(stripMetadata(simple, 'image/webp'), simple);
  assert.throws(() => stripMetadata(simple.subarray(0, simple.length - 3), 'image/webp'));
  assert.throws(() => stripMetadata(Buffer.from('RIFF'), 'image/webp'));
});

// ---------- startup migration ----------
test('migration: cleans old rows once, leaves unparseable rows, guarded by user_version', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE photos (id INTEGER PRIMARY KEY AUTOINCREMENT, mime_type TEXT NOT NULL, data BLOB NOT NULL)');
  const ins = db.prepare('INSERT INTO photos (mime_type, data) VALUES (?, ?)');
  ins.run('image/jpeg', baseJpeg(Buffer.from('SECRETTRAILER')));
  ins.run('image/png', apng());
  ins.run('image/gif', gif());
  ins.run('image/jpeg', Buffer.from('garbage'));
  const logs = [];
  const r = stripExistingPhotos(db, (m) => logs.push(m));
  assert.deepEqual(r, { skipped: false, cleaned: 3, failed: 1 });
  assert.equal(logs.length, 1);
  const rows = db.prepare('SELECT id, data FROM photos ORDER BY id').all();
  for (const row of rows.slice(0, 3)) assert.equal(leaks(Buffer.from(row.data)), false);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  // second run does nothing, even for a new dirty row
  ins.run('image/jpeg', baseJpeg());
  assert.equal(stripExistingPhotos(db).skipped, true);
  assert.equal(leaks(Buffer.from(db.prepare('SELECT data FROM photos WHERE id = 5').get().data)), true);
});
