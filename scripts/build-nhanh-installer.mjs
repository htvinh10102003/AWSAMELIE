#!/usr/bin/env node
// Dong bo cai Windows co giao dien (.exe WinForms, khong cua so CMD).
// Chay: node scripts/build-nhanh-installer.mjs <extension.zip> <out.exe> [version]
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installerRoot = join(repoRoot, 'extension/nhanh-session-linker/installer');
const [zipArg, outArg, versionArg] = process.argv.slice(2);
if (!zipArg || !outArg) {
  throw new Error('Thieu <extension.zip> <out.exe> [version]');
}
const zipPath = resolve(zipArg);
const outPath = resolve(outArg);
const manifest = JSON.parse(readFileSync(
  join(repoRoot, 'extension/nhanh-session-linker/manifest.json'), 'utf8'));
const version = versionArg || manifest.version;
const dotnetCandidates = [
  process.env.DOTNET,
  join(homedir(), 'workspace/tools/dotnet/dotnet'),
  'dotnet',
].filter(Boolean);
const dotnet = dotnetCandidates.find((candidate) => candidate === 'dotnet' || existsSync(candidate));

const staging = mkdtempSync(join(tmpdir(), 'wms-nhanh-installer-'));
try {
  writeFileSync(
    join(staging, 'Installer.csproj'),
    readFileSync(join(installerRoot, 'Installer.csproj'), 'utf8')
      .replaceAll('__VERSION__', version),
  );
  cpSync(join(installerRoot, 'app.manifest'), join(staging, 'app.manifest'));
  cpSync(zipPath, join(staging, 'extension.zip'));
  cpSync(
    join(repoRoot, 'extension/nhanh-session-linker/icons/icon128.png'),
    join(staging, 'icon128.png'),
  );
  const program = readFileSync(join(installerRoot, 'Program.cs'), 'utf8')
    .replaceAll('__VERSION__', version);
  writeFileSync(join(staging, 'Program.cs'), program);

  const build = spawnSync(dotnet, [
    'build', join(staging, 'Installer.csproj'),
    '-c', 'Release',
    '--nologo',
    '-p:UseSharedCompilation=false',
  ], { cwd: staging, encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error(`Build bo cai that bai:\n${build.stdout || ''}\n${build.stderr || ''}`);
  }

  const builtExe = join(
    staging, 'bin/Release/net48/Cai-WMS-Nhanh-Extension.exe');
  if (!existsSync(builtExe)) throw new Error(`Khong thay file exe sau build: ${builtExe}`);
  mkdirSync(dirname(outPath), { recursive: true });
  cpSync(builtExe, outPath);
  const bytes = readFileSync(outPath).length;
  console.log(JSON.stringify({ zipPath, outPath, version, bytes }, null, 2));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
