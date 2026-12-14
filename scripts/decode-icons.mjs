// Icon PNG trong repo luu dang base64 (.b64) vi duong day len khong giu
// duoc nhi phan; giai ma thanh PNG that truoc khi build de Chrome cai
// dat duoc ung dung.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
for (const name of ['icon-192', 'icon-512', 'wms-logo']) {
  const src = `public/${name}.png.b64`;
  if (!existsSync(src)) continue;
  const b64 = readFileSync(src, 'utf8').trim();
  writeFileSync(`public/${name}.png`, Buffer.from(b64, 'base64'));
  console.log(`decoded ${name}.png`);
}
