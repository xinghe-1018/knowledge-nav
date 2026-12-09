// 从 public/icon.svg 生成应用图标：launcher/icon.ico（多尺寸）、launcher/icon.png、public/icon-180.png
// 用法：npm run icon（需要 Playwright 的 Chromium 或本机 Edge）
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(root, 'package.json'));
const { chromium } = require('playwright');

const SOURCE = path.join(root, 'public', 'icon.svg');
const SIZES = [16, 24, 32, 48, 64, 128, 180, 256];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const svg = fs.readFileSync(SOURCE, 'utf8');
const dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

const launch = async () => {
  try {
    return await chromium.launch();
  } catch {
    // 没装 Playwright 自带 Chromium 时退回本机 Edge
    return await chromium.launch({
      executablePath:
        process.env.KN_EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    });
  }
};

const browser = await launch();
const pngs = {};
try {
  for (const size of SIZES) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(
      '<body style="margin:0;background:transparent"><img src="' +
        dataUrl +
        '" style="width:' +
        size +
        'px;height:' +
        size +
        'px;display:block"></body>',
    );
    await page.waitForTimeout(220);
    pngs[size] = await page.screenshot({ omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}

// ICO：6 字节头 + N 个 16 字节目录项 + PNG 载荷（Vista 及以上支持 PNG）
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(ICO_SIZES.length, 4);
let offset = 6 + 16 * ICO_SIZES.length;
const entries = [];
const payloads = [];
for (const size of ICO_SIZES) {
  const png = pngs[size];
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0);
  entry.writeUInt8(size >= 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2);
  entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += png.length;
  entries.push(entry);
  payloads.push(png);
}

fs.writeFileSync(path.join(root, 'launcher', 'icon.ico'), Buffer.concat([header, ...entries, ...payloads]));
fs.writeFileSync(path.join(root, 'launcher', 'icon.png'), pngs[256]);
fs.writeFileSync(path.join(root, 'public', 'icon-180.png'), pngs[180]);
console.log('[icon] 已生成 launcher/icon.ico（' + ICO_SIZES.join('/') + '）、launcher/icon.png、public/icon-180.png');
