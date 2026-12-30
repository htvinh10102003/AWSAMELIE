#!/usr/bin/env node
// Dong bo cai Windows mot file .cmd chua ZIP extension base64.
// Chay: node scripts/build-nhanh-installer.mjs <extension.zip> <out.cmd>
import { readFileSync, writeFileSync } from 'node:fs';

const [zipPath, outPath] = process.argv.slice(2);
if (!zipPath || !outPath) throw new Error('Thieu <extension.zip> <out.cmd>');
const b64 = readFileSync(zipPath).toString('base64');
const chunks = b64.match(/.{1,100}/g) || [];
const lines = [
  '@echo off',
  'setlocal EnableExtensions',
  'chcp 65001 >nul',
  'title Cai WMS - Nhanh link',
  'set "TARGET=%LOCALAPPDATA%\\WMS\\NhanhExtension"',
  'set "TMPZIP=%TEMP%\\wms-nhanh-extension.zip"',
  'set "TMPB64=%TEMP%\\wms-nhanh-extension.b64"',
  'if not exist "%TARGET%" mkdir "%TARGET%"',
  'if exist "%TMPB64%" del /q "%TMPB64%"',
  ...chunks.map((chunk) => `>>"%TMPB64%" echo ${chunk}`),
  'certutil -f -decode "%TMPB64%" "%TMPZIP%" >nul',
  'if errorlevel 1 goto :fail',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:TMPZIP -DestinationPath $env:TARGET -Force"',
  'if errorlevel 1 goto :fail',
  'powershell -NoProfile -Command "Set-Clipboard -Value $env:TARGET"',
  'echo.',
  'echo Da cai extension vao: %TARGET%',
  'echo Duong dan da duoc copy.',
  'echo.',
  'echo Neu cai moi: bat Che do danh cho nha phat trien, bam Tai tien ich da giai nen, dan duong dan.',
  'echo Neu cap nhat: chi bam Reload o extension WMS - Nhanh link, khong xoa de giu ghep PC.',
  'start "" chrome "chrome://extensions"',
  'pause',
  'exit /b 0',
  ':fail',
  'echo Cai dat that bai. Hay chup man hinh nay gui quan tri.',
  'pause',
  'exit /b 1',
  '',
];
writeFileSync(outPath, lines.join('\r\n'));
console.log(JSON.stringify({ zipPath, outPath, bytes: Buffer.byteLength(lines.join('\r\n')) }));
