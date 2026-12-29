#!/usr/bin/env node
// Dong goi extension Nhanh:
// - unpacked: giu manifest key -> ID bjaj... + ghep PC hien tai.
// - store: bo manifest key/update_url (Web Store tu quan ly ID/update).
// - store --first-upload --key-pem <path>: chi dung lan upload Store dau
//   tien neu co private key goc; script kiem tra public key suy ra khop
//   manifest key roi moi dua key.pem vao ZIP de giu nguyen ID. ZIP do chua
//   private key: chi upload thang Developer Dashboard, khong chia se.
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extRoot = join(repoRoot, 'extension/nhanh-session-linker');
const args = process.argv.slice(2);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const target = valueOf('--target') || 'unpacked';
const firstUpload = args.includes('--first-upload');
const keyPemPath = valueOf('--key-pem');
if (!['unpacked', 'store'].includes(target)) {
  throw new Error('--target chi nhan unpacked|store');
}
if (firstUpload && target !== 'store') throw new Error('--first-upload chi dung voi --target store');
if (keyPemPath && !firstUpload) throw new Error('--key-pem chi dung kem --first-upload');
if (firstUpload && !keyPemPath) throw new Error('--first-upload can --key-pem <path>');

const manifest = JSON.parse(readFileSync(join(extRoot, 'manifest.json'), 'utf8'));
const out = resolve(valueOf('--out') ||
  join(repoRoot, `nhanh-session-linker-v${manifest.version}${target === 'store' ? '-store' : ''}.zip`));
const files = [
  'manifest.json', 'background.js', 'shared.js', 'content.js', 'page-hook.js',
  'wms-content.js', 'popup.html', 'popup.js', 'config.js',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
];

const staging = mkdtempSync(join(tmpdir(), 'nhanh-extension-'));
try {
  for (const file of files) {
    const dest = join(staging, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(extRoot, file), dest);
  }
  if (target === 'store') {
    const storeManifest = { ...manifest };
    delete storeManifest.key;
    delete storeManifest.update_url;
    writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify(storeManifest, null, 2)}\n`);
  }
  if (firstUpload) {
    const pem = readFileSync(resolve(keyPemPath), 'utf8');
    const publicKey = createPublicKey(createPrivateKey(pem));
    const derived = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    if (derived !== manifest.key) {
      throw new Error('key.pem khong khop manifest key/ID hien tai; dung dong goi de tranh doi ID ngoai y muon');
    }
    writeFileSync(join(staging, 'key.pem'), pem, { mode: 0o600 });
    console.warn('CANH BAO: ZIP first-upload chua private key. Chi upload thang Chrome Web Store Developer Dashboard.');
  }
  mkdirSync(dirname(out), { recursive: true });
  if (existsSync(out)) rmSync(out);
  const zip = spawnSync('zip', ['-qr', out, '.'], { cwd: staging, encoding: 'utf8' });
  if (zip.status !== 0) throw new Error(`zip that bai: ${zip.stderr || zip.stdout}`);
  const bytes = readFileSync(out);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  console.log(JSON.stringify({
    target, firstUpload, version: manifest.version, out,
    bytes: bytes.length, sha256,
  }, null, 2));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
