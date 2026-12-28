import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    return e.isDirectory() ? files(path) : /\.(js|jsx)$/.test(e.name) ? [path] : [];
  });
}

test('src does not call native alert/confirm/prompt', () => {
  const offenders = [];
  for (const file of files('src')) {
    if (file.endsWith('.test.js')) continue;
    const text = readFileSync(file, 'utf8');
    if (/(^|[^A-Za-z.])(window\.|globalThis\.|self\.)?(alert|confirm|prompt)\s*\(/.test(text)) offenders.push(file);
    if (/window\s*\[\s*['"](alert|confirm|prompt)['"]\s*\]/.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});
