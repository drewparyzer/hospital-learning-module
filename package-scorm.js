'use strict';
/**
 * SCORM 1.2 packager — zero dependencies.
 * Generates imsmanifest.xml and zips the whole module (stored, uncompressed —
 * valid ZIP, accepted by every LMS) into dist/<title>-scorm.zip.
 *
 *   node package-scorm.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const EXCLUDE = new Set(['dist', '.git', 'node_modules', 'test-engine.js', 'test-text-checks.js', 'package-scorm.js', 'SCHEMA.md', 'a11y-check.js', 'serve.py', '.backups', 'demo-module.json', 'DESIGN.md']);

// ── Collect files ─────────────────────────────────────────────────────────────
function collect(dir, base = '') {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (EXCLUDE.has(name)) continue;
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...collect(full, rel));
    else out.push(rel);
  }
  return out;
}

// ── Manifest ──────────────────────────────────────────────────────────────────
function buildManifest(title, files) {
  const fileTags = files.map(f => `        <file href="${f.replace(/&/g, '&amp;')}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="com.module.${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}" version="1.2"
    xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
    xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.imsproject.org/xsd/imscp_rootv1p1p2 imscp_rootv1p1p2.xsd
                        http://www.imsglobal.org/xsd/imsmd_rootv1p2p1 imsmd_rootv1p2p1.xsd
                        http://www.adlnet.org/xsd/adlcp_rootv1p2 adlcp_rootv1p2.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="ORG-1">
    <organization identifier="ORG-1">
      <title>${title}</title>
      <item identifier="ITEM-1" identifierref="RES-1">
        <title>${title}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES-1" type="webcontent" adlcp:scormtype="sco" href="index.html">
${fileTags}
    </resource>
  </resources>
</manifest>
`;
}

// ── Minimal ZIP writer (stored entries) ───────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  // entries: [{name, data:Buffer}]
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);   // local header sig
    local.writeUInt16LE(20, 4);           // version needed
    local.writeUInt16LE(0x0800, 6);       // flags: UTF-8 names
    local.writeUInt16LE(0, 8);            // method: stored
    local.writeUInt16LE(0, 10);           // mod time
    local.writeUInt16LE(0x5821, 12);      // mod date (arbitrary valid)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, e.data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);     // central header sig
    cen.writeUInt16LE(20, 4);             // version made by
    cen.writeUInt16LE(20, 6);             // version needed
    cen.writeUInt16LE(0x0800, 8);         // flags
    cen.writeUInt16LE(0, 10);             // method
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x5821, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(e.data.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cen, nameBuf]));

    offset += local.length + nameBuf.length + e.data.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ── Main ──────────────────────────────────────────────────────────────────────
const moduleJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'module.json'), 'utf8'));
const title = moduleJson.title || 'module';

let files = collect(ROOT).filter(f => f !== 'imsmanifest.xml');
const manifest = buildManifest(title, ['imsmanifest.xml', ...files]);
fs.writeFileSync(path.join(ROOT, 'imsmanifest.xml'), manifest);
files = ['imsmanifest.xml', ...files];

const entries = files.map(f => ({
  name: f.replace(/\\/g, '/'),
  data: fs.readFileSync(path.join(ROOT, f)),
}));

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
const safeName = title.replace(/[^\w\- ]/g, '').replace(/\s+/g, '-');
const outPath = path.join(ROOT, 'dist', `${safeName}-scorm.zip`);
fs.writeFileSync(outPath, zip(entries));

const mb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
console.log(`Packaged ${entries.length} files → ${path.relative(ROOT, outPath)} (${mb} MB)`);
console.log('Upload the zip directly to any SCORM 1.2 LMS.');
