// Test releases for Windows, laid out like GitHub's (<out>/latest/download, <out>/download/v<version>): a .tar.gz of
// this checkout, and a manifest that pins the Node.js zip and the Chrome for Testing zip given. Used by
// test/win-install.mjs and test/e2e-win.mjs.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, gzipSync } from 'node:zlib';

const sha = b => createHash('sha256').update(b).digest('hex');
// A .tar.gz and a .zip, written here; a release laid out like GitHub's.
export function tar(entries) {
  const blocks = [];
  for (const [name, data, type = '0'] of entries) {
    const h = Buffer.alloc(512), d = data ? Buffer.from(data) : Buffer.alloc(0);
    h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(d.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write(type, 156);
    if (type === '2') h.write(String(data), 157);
    h.write('ustar\0', 257); h.write('00', 263); h.fill(' ', 148, 156);
    let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h); if (type !== '2') { blocks.push(d); blocks.push(Buffer.alloc((512 - d.length % 512) % 512)); }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
export function zip(files) {   // [name, data, unixMode?]: stored, not compressed
  const local = [], central = []; let off = 0;
  for (const [name, data, mode] of files) {
    const d = Buffer.from(data), n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(d);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x0314, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(((mode || 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(off, 42);
    local.push(l, n, d); central.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}

/** A release of this checkout (root) as version v. chrome: the Chrome for Testing zip's bytes its manifest pins (or
 *  chromeSha, its checksum, when the zip is too big to read here). broken: without the service's gateway starter. */
export function makeRelease(out, v, { root, pin, chrome, chromeSha, broken = false, nodeSha = pin.NODE_WIN_X64_SHA256 }) {
  const files = [];
  const add = dir => { for (const f of readdirSync(join(root, dir), { withFileTypes: true })) { if (f.isDirectory()) add(join(dir, f.name)); else if (/\.(mjs|cs|md|json|js|html|css|png|svg)$/.test(f.name)) files.push([join(dir, f.name).replaceAll('\\', '/'), readFileSync(join(root, dir, f.name))]); } };
  for (const d of ['gateway', 'cli', 'skill', 'addon', 'setup']) add(d);
  files.push(['VERSION', v + '\n']);
  const T = tar(broken ? files.filter(([n]) => n !== 'gateway/service-win.mjs') : files);
  const nurl = `https://nodejs.org/dist/${pin.NODE_VERSION}/node-${pin.NODE_VERSION}-win`, CV = pin.CHROME_WIN_VERSION;
  const m = { name: 'batcave', version: v, tarball: `batcave-${v}.tar.gz`, sha256: sha(T),
    node_win: { x64: { version: pin.NODE_VERSION, url: nurl + '-x64.zip', sha256: nodeSha }, arm64: { version: pin.NODE_VERSION, url: nurl + '-arm64.zip', sha256: pin.NODE_WIN_ARM64_SHA256 } },
    chrome_win: { version: CV, url: `https://storage.googleapis.com/chrome-for-testing-public/${CV}/win64/chrome-win64.zip`, sha256: chromeSha || sha(chrome) } };
  for (const d of [join(out, 'latest', 'download'), join(out, 'download', 'v' + v)]) mkdirSync(d, { recursive: true });
  const rel = join(out, 'download', 'v' + v);
  writeFileSync(join(rel, `batcave-${v}.tar.gz`), T); writeFileSync(join(rel, 'manifest.json'), JSON.stringify(m));
  copyFileSync(join(rel, 'manifest.json'), join(out, 'latest', 'download', 'manifest.json'));
  return rel;
}
