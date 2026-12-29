// batcavekey on Windows: the only program that seals or opens batcave secrets there, with the same commands and the same
// record files as the Mac's batcavekey (gateway/batcavekey.swift). Only the key that seals the data key differs, because
// Windows has no Secure Enclave.
//
// How a secret is protected:
//   - Each secret is sealed with AES-256-GCM under one random 256-bit data key, bound to its site and username (extra
//     authenticated data): the Mac's record format, byte for byte ("agent-vault rec v1").
//   - The data key is sealed under a key-encryption key made from TWO secrets, so an attacker must get both:
//       1. a 32-byte secret encrypted to an RSA-2048 key inside this PC's TPM (Microsoft Platform Crypto Provider). The
//          private key is made in the chip and can never leave it: a copied batcave folder is useless on any other machine.
//       2. an ML-KEM-768 shared secret (post-quantum, NIST FIPS 203). Its private key is sealed by Windows DPAPI under
//          the account the batcave runs as, so breaking RSA (a quantum computer) still leaves this machine's DPAPI keys.
//     HKDF-SHA256 over both makes the key-encryption key, as on the Mac.
//   - Every file starts with a version label, so the algorithms can be swapped and everything re-sealed (rewrap).
//   - Only Node's own cryptography (OpenSSL), the TPM's and Windows' DPAPI. No home-made cryptography.
//
//   node batcavekey-win.mjs init   <dir>                      the TPM key, the ML-KEM key and the data key (once)
//   node batcavekey-win.mjs put    <dir> <origin> <username>  secret on stdin
//   node batcavekey-win.mjs get    <dir> <origin> <username>  secret on stdout, for the gateway's memory only
//   node batcavekey-win.mjs del    <dir> <origin> <username>
//   node batcavekey-win.mjs rewrap <dir>                      a new TPM key and ML-KEM key, the data key re-sealed
//   node batcavekey-win.mjs info   <dir>                      algorithm labels, no secrets
//   node batcavekey-win.mjs forget <dir>                      removes the TPM key (an uninstall): the batcave can't be opened again
//
// Release signatures, as on the Mac (ML-DSA-65 + P-256, both must check):
//   node batcavekey-win.mjs release-verify <keys> <manifest> <sig>
//   node batcavekey-win.mjs release-keygen <dir> test     test keys only (software, in files): real release keys are made
//   node batcavekey-win.mjs release-sign   <dir> <manifest>   and used on the maker's Mac, behind Touch ID
//
// Tests: BATCAVEKEY_SOFTWARE=1 puts a software RSA key (a file in the batcave folder) in place of the TPM and skips DPAPI,
// for machines with no TPM (GitHub's). A batcave made so says so in its label and opens only with the same setting.

import { spawnSync } from 'node:child_process';
import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, decapsulate, encapsulate,
  generateKeyPairSync, hkdfSync, privateDecrypt, publicEncrypt, randomBytes, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SOFT = process.env.BATCAVEKEY_SOFTWARE === '1';
const KEK_LABEL = 'batcave kek v1 mlkem768+tpm-rsa2048-oaep256+dpapi hkdf-sha256 aes-256-gcm';
const KEK_LABEL_SOFT = 'batcave kek v1 mlkem768+software-rsa2048-oaep256 (tests only) hkdf-sha256 aes-256-gcm';
const REC_LABEL = 'agent-vault rec v1 aes-256-gcm';   // the Mac's own: the records are the same
const KEYS_LABEL = 'vault release keys v1 mldsa65+p256';
const SIG_LABEL = 'vault release sig v1 mldsa65+p256';

const die = (m, c = 1) => { process.stderr.write(m + '\n'); process.exit(c); };
const write = (file, data) => { writeFileSync(file + '.new', data, { mode: 0o600 }); renameSync(file + '.new', file); };

// Length-prefixed fields (4-byte big-endian length), the Mac's own, so no separator can be confused with data.
export const pack = parts => Buffer.concat(parts.flatMap(p => { const b = Buffer.from(p); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return [n, b]; }));
export function unpack(d) {
  const out = []; let i = 0;
  while (i < d.length) {
    if (d.length - i < 4) throw new Error('corrupt file');
    const n = d.readUInt32BE(i); i += 4;
    if (d.length - i < n) throw new Error('corrupt file');
    out.push(d.subarray(i, i + n)); i += n;
  }
  return out;
}

// AES-256-GCM in CryptoKit's "combined" form: 12-byte nonce, ciphertext, 16-byte tag.
export function seal(key, plain, aad) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(aad);
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
export function open(key, combined, aad) {
  if (combined.length < 28) throw new Error('corrupt sealed box');
  const d = createDecipheriv('aes-256-gcm', key, combined.subarray(0, 12)); d.setAAD(aad); d.setAuthTag(combined.subarray(-16));
  return Buffer.concat([d.update(combined.subarray(12, -16)), d.final()]);
}

// ---------------------------------------------------------------------------------------------------- the TPM and DPAPI

// One PowerShell per call; what it is given and gives back goes over stdin and stdout as JSON (never on its command line).
const PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$q = [Console]::In.ReadToEnd() | ConvertFrom-Json
$prov = [System.Security.Cryptography.CngProvider]::new('Microsoft Platform Crypto Provider')
$b = { param($s) [Convert]::FromBase64String($s) }
$s = { param($x) [Convert]::ToBase64String($x) }
$entropy = [Text.Encoding]::UTF8.GetBytes('batcave batcavekey mlkem')
$r = @{}
if ($q.op -eq 'create') {
  $cp = New-Object System.Security.Cryptography.CngKeyCreationParameters
  $cp.Provider = $prov
  $cp.Parameters.Add([System.Security.Cryptography.CngProperty]::new('Length', [BitConverter]::GetBytes(2048), [System.Security.Cryptography.CngPropertyOptions]::None))
  $k = [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::Rsa, $q.name, $cp)
  $p = (New-Object System.Security.Cryptography.RSACng $k).ExportParameters($false)
  $r.n = & $s $p.Modulus; $r.e = & $s $p.Exponent
  $r.dpapi = & $s ([System.Security.Cryptography.ProtectedData]::Protect((& $b $q.mlkem), $entropy, 'CurrentUser'))
}
elseif ($q.op -eq 'open') {
  $k = [System.Security.Cryptography.CngKey]::Open($q.name, $prov)
  $r.s2 = & $s ((New-Object System.Security.Cryptography.RSACng $k).Decrypt((& $b $q.ct), [System.Security.Cryptography.RSAEncryptionPadding]::OaepSHA256))
  $r.mlkem = & $s ([System.Security.Cryptography.ProtectedData]::Unprotect((& $b $q.dpapi), $entropy, 'CurrentUser'))
}
elseif ($q.op -eq 'delete') {
  if ([System.Security.Cryptography.CngKey]::Exists($q.name, $prov)) { [System.Security.Cryptography.CngKey]::Open($q.name, $prov).Delete() }
}
[Console]::Out.Write(($r | ConvertTo-Json -Compress))
`;
function ps(q) {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], { input: JSON.stringify(q), encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 20 });
  if (r.status !== 0) die('the TPM or DPAPI refused: ' + (r.stderr || '').split('\n').find(l => l.trim()) || 'no answer');
  return JSON.parse(r.stdout || '{}');
}
const b64 = x => Buffer.from(x).toString('base64');
const rsaPublic = (n, e) => createPublicKey({ key: { kty: 'RSA', n: Buffer.from(n, 'base64').toString('base64url'), e: Buffer.from(e, 'base64').toString('base64url') }, format: 'jwk' });
const OAEP = key => ({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' });

/** A new hardware key and the ML-KEM private key sealed: { name, pub, dpapi }. Software in tests. */
function newHolder(dir, mlkemPriv) {
  const name = 'batcave-' + createHash('sha256').update(dir).digest('hex').slice(0, 16) + '-' + randomBytes(4).toString('hex');
  if (SOFT) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    write(join(dir, `${name}.soft-rsa.pem`), privateKey.export({ format: 'pem', type: 'pkcs8' }));
    return { name, pub: publicKey, dpapi: mlkemPriv };
  }
  const r = ps({ op: 'create', name, mlkem: b64(mlkemPriv) });
  return { name, pub: rsaPublic(r.n, r.e), dpapi: Buffer.from(r.dpapi, 'base64') };
}
/** s2 and the ML-KEM private key, from the hardware key. */
function fromHolder(dir, name, ct, dpapi) {
  if (SOFT) return { s2: privateDecrypt(OAEP(createPrivateKey(readFileSync(join(dir, `${name}.soft-rsa.pem`)))), ct), mlkem: dpapi };
  const r = ps({ op: 'open', name, ct: b64(ct), dpapi: b64(dpapi) });
  return { s2: Buffer.from(r.s2, 'base64'), mlkem: Buffer.from(r.mlkem, 'base64') };
}
function dropHolder(dir, name) {
  if (SOFT) rmSync(join(dir, `${name}.soft-rsa.pem`), { force: true });
  else ps({ op: 'delete', name });
}

// ---------------------------------------------------------------------------------------------------- the batcave

const label = () => SOFT ? KEK_LABEL_SOFT : KEK_LABEL;
const kek = (s1, s2, salt) => Buffer.from(hkdfSync('sha256', Buffer.concat([s1, s2]), salt, Buffer.from(label()), 32));

/** Seal the data key to a fresh hardware key and ML-KEM key, and write everything. The old hardware key goes after. */
export function sealDataKey(dir, dataKey) {
  const old = existsSync(join(dir, 'key.sealed')) ? unpack(readFileSync(join(dir, 'key.sealed'))) : null;
  const ml = generateKeyPairSync('ml-kem-768');
  const { sharedKey: s1, ciphertext: enc } = encapsulate(ml.publicKey);
  const h = newHolder(dir, ml.privateKey.export({ format: 'der', type: 'pkcs8' }));
  const s2 = randomBytes(32), salt = randomBytes(32);
  const box = seal(kek(s1, s2, salt), dataKey, Buffer.from(label()));
  write(join(dir, 'key.sealed'), pack([label(), h.name, publicEncrypt(OAEP(h.pub), s2), h.dpapi, enc, salt, box]));
  if (old && old[1] && String(old[1]) !== h.name) dropHolder(dir, String(old[1]));
}

export function dataKey(dir) {
  const f = unpack(readFileSync(join(dir, 'key.sealed')));
  if (f.length !== 7 || String(f[0]) !== label()) die(String(f[0]) === KEK_LABEL_SOFT || String(f[0]) === KEK_LABEL ? 'batcave key file was made ' + (SOFT ? 'with the TPM' : 'for tests (BATCAVEKEY_SOFTWARE)') : 'batcave key file has an unknown version');
  const { s2, mlkem } = fromHolder(dir, String(f[1]), f[2], f[3]);
  const s1 = decapsulate(createPrivateKey({ key: mlkem, format: 'der', type: 'pkcs8' }), f[4]);
  return open(kek(s1, s2, f[5]), f[6], Buffer.from(label()));
}

export const recordName = (origin, user) => 'rec-' + createHash('sha256').update(pack([origin, user])).digest('hex');
const aad = (origin, user) => pack([REC_LABEL, origin, user]);

function put(dir, origin, user, secret) { write(join(dir, recordName(origin, user)), pack([REC_LABEL, seal(dataKey(dir), secret, aad(origin, user))])); }
function get(dir, origin, user) {
  const file = join(dir, recordName(origin, user));
  if (!existsSync(file)) die('not found', 3);
  const f = unpack(readFileSync(file));
  if (f.length !== 2 || String(f[0]) !== REC_LABEL) die('record has an unknown version');
  return open(dataKey(dir), f[1], aad(origin, user));
}

// ---------------------------------------------------------------------------------------------------- release signatures

const readB64 = path => Buffer.from(readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).join(''), 'base64');
const releaseMessage = manifest => pack([SIG_LABEL, manifest]);
const p256Public = raw => createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(0, 32).toString('base64url'), y: raw.subarray(32, 64).toString('base64url') }, format: 'jwk' });
const mldsaPublic = raw => createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: raw.toString('base64url') }, format: 'jwk' });

export function releaseVerify(keysPath, manifestPath, sigPath) {
  try {
    const k = unpack(readB64(keysPath)), s = unpack(readB64(sigPath));
    if (k.length !== 3 || String(k[0]) !== KEYS_LABEL || s.length !== 3 || String(s[0]) !== SIG_LABEL || k[2].length !== 64 || s[2].length !== 64) return false;
    const msg = releaseMessage(readFileSync(manifestPath));
    return verify(null, msg, mldsaPublic(k[1]), s[1]) && verify('sha256', msg, { key: p256Public(k[2]), dsaEncoding: 'ieee-p1363' }, s[2]);
  } catch { return false; }
}

function releaseKeygen(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(join(dir, 'mldsa.key'))) die(`release keys already exist in ${dir}`);
  const ml = generateKeyPairSync('ml-dsa-65'), ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  write(join(dir, 'test'), 'test keys: in files, no Touch ID');
  write(join(dir, 'mldsa.key'), ml.privateKey.export({ format: 'der', type: 'pkcs8' }));
  write(join(dir, 'p256.key'), ec.privateKey.export({ format: 'der', type: 'pkcs8' }));
  const j = ec.publicKey.export({ format: 'jwk' });
  console.log('# Batcave release keys: ML-DSA-65 (post-quantum) + P-256. A release installs only if both signatures check.');
  console.log(pack([KEYS_LABEL, ml.publicKey.export({ format: 'raw-public' }), Buffer.concat([Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')])]).toString('base64'));
}
function releaseSign(dir, manifestPath) {
  if (!existsSync(join(dir, 'test'))) die('release keys made on a Mac sign only there, behind Touch ID');
  const msg = releaseMessage(readFileSync(manifestPath)), key = f => createPrivateKey({ key: readFileSync(join(dir, f)), format: 'der', type: 'pkcs8' });
  console.log('# Batcave release signature: ML-DSA-65 + P-256 over the manifest.');
  console.log(pack([SIG_LABEL, sign(null, msg, key('mldsa.key')), sign('sha256', msg, { key: key('p256.key'), dsaEncoding: 'ieee-p1363' })]).toString('base64'));
}

// ---------------------------------------------------------------------------------------------------- the command

const readStdin = () => { try { return readFileSync(0); } catch { return Buffer.alloc(0); } };

export function main(a) {
  switch (a[0]) {
    case 'release-verify': if (a.length !== 4) die('usage: batcavekey release-verify <keys> <manifest> <sig>', 2); if (releaseVerify(a[1], a[2], a[3])) { console.log('ok'); return 0; } die('bad signature');
    case 'release-keygen': if (a.length !== 3 || a[2] !== 'test') die('usage: batcavekey release-keygen <dir> test (real release keys are made on the maker\'s Mac)', 2); releaseKeygen(a[1]); return 0;
    case 'release-sign': if (a.length !== 3) die('usage: batcavekey release-sign <dir> <manifest>', 2); releaseSign(a[1], a[2]); return 0;
  }
  const usage = 'usage: batcavekey init|put|get|del|rewrap|info|forget <dir> [origin username]';
  if (a.length < 2) die(usage, 2);
  const dir = a[1];
  try {
    switch (`${a[0]} ${a.length}`) {
      case 'init 2':
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (existsSync(join(dir, 'key.sealed'))) die('already set up');
        sealDataKey(dir, randomBytes(32)); return 0;
      case 'rewrap 2': sealDataKey(dir, dataKey(dir)); return 0;
      case 'info 2': console.log(label()); console.log(REC_LABEL); return 0;
      case 'forget 2': { const f = unpack(readFileSync(join(dir, 'key.sealed'))); dropHolder(dir, String(f[1])); return 0; }
      case 'put 4': { const s = readStdin(); if (!s.length) die('empty secret'); put(dir, a[2], a[3], s); return 0; }
      case 'get 4': process.stdout.write(get(dir, a[2], a[3])); return 0;
      case 'del 4': rmSync(join(dir, recordName(a[2], a[3]))); return 0;
      default: die(usage, 2);
    }
  } catch (e) { die('failed: ' + e.message); }
}

if (process.argv[1] && /batcavekey-win\.mjs$/.test(process.argv[1])) process.exitCode = main(process.argv.slice(2));
