// 画标志，再做成三个系统的图标和界面里用的那一份。只有想改标志时才需要运行：
//   cd frontend && node apps/icon.mjs
// 图形：一个安静的黑圆，光从它背后炸开，越往右上冲得越远。
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..', '..');
const INK = '#F5F2EB', NIGHT = '#050506', RADIUS = 156, TURN = Math.PI * 2;

/** 同一个种子永远得到同一个数，每次画出来都一样。 */
function random(seed) {
  let value = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d);
  value = Math.imul(value ^ value >>> 12, 0x297a2d39);
  return ((value ^ value >>> 15) >>> 0) / 4294967296;
}

/** 越小的图标，光丝越少越粗，不然会糊成一团。 */
function detail(size) {
  if (size > 400) return { count: 460, width: 4.3, shortest: 20, ring: 7 };
  if (size > 150) return { count: 230, width: 8, shortest: 22, ring: 7 };
  if (size > 70) return { count: 120, width: 14, shortest: 24, ring: 14 };
  if (size > 30) return { count: 54, width: 28, shortest: 30, ring: 14 };
  return { count: 30, width: 46, shortest: 34, ring: 20 };
}

/** 圆心在 (x, y)，圆的半径是 156 × scale。返回光丝和贴着圆的那一圈。 */
function mark(size, x, y, scale = 1, digits = 1) {
  const { count, width, shortest, ring } = detail(size);
  const at = (dx, dy) => `${(x + dx * scale).toFixed(digits)},${(y + dy * scale).toFixed(digits)}`;
  let rays = '';
  for (let index = 0; index < count; index += 1) {
    const angle = (index + 0.5 * (random(index * 31 + 11) - 0.5)) / count * TURN;
    const facing = ((1 + Math.cos(angle - Math.PI / 4)) / 2) ** 2.35;
    const jitter = random(index * 97 + 77), rank = random(index * 53 + 33);
    const reach = rank > 0.9 ? 1 : rank > 0.55 ? 0.66 : 0.4;
    const wave = 1 + 0.13 * Math.sin(5 * angle + 1.1) + 0.09 * Math.sin(9 * angle + 4);
    const length = Math.min(shortest + 8 + 14 * jitter + 455 * facing * reach * (0.72 + 0.28 * jitter) * wave, shortest + 470);
    const cos = Math.cos(angle), sin = -Math.sin(angle), half = width * (0.75 + 0.75 * facing) / 2, base = RADIUS - 3;
    rays += `M${at(cos * base - sin * half, sin * base + cos * half)}L${at(cos * (RADIUS + length), sin * (RADIUS + length))}`
      + `L${at(cos * base + sin * half, sin * base - cos * half)}Z`;
  }
  const circle = (radius) => {
    const r = (radius * scale).toFixed(digits);
    return `M${at(-radius, 0)}A${r},${r} 0 1,0 ${at(radius, 0)}A${r},${r} 0 1,0 ${at(-radius, 0)}Z`;
  };
  return { rays, ring: circle(RADIUS + ring) + circle(RADIUS), hole: circle(RADIUS) };
}

/** 圆角方块的图标。plate 是方块占画布的多少：苹果规定四周留白，Windows 不用留。 */
function icon(size, plate) {
  const shown = size * plate;
  const zoom = shown > 70 ? 1 : shown > 30 ? 1.1 : 1.22;
  const [x, y] = shown > 70 ? [432, 592] : shown > 30 ? [424, 600] : [416, 608];
  const { rays, ring, hole } = mark(shown, x, y, zoom);
  const edge = (1 - plate) * 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="${size}" height="${size}">
    <defs><clipPath id="plate"><rect width="1024" height="1024" rx="231"/></clipPath>
    <radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="502" cy="522" r="620">
      <stop offset=".19" stop-color="${INK}" stop-opacity=".13"/><stop offset=".56" stop-color="${INK}" stop-opacity=".035"/>
      <stop offset="1" stop-color="${INK}" stop-opacity="0"/></radialGradient></defs>
    <g transform="translate(${edge} ${edge}) scale(${plate})"><g clip-path="url(#plate)">
      <rect width="1024" height="1024" fill="${NIGHT}"/>${shown > 100 ? '<rect width="1024" height="1024" fill="url(#glow)"/>' : ''}
      <path fill="${INK}" d="${rays}"/><path fill="${INK}" fill-rule="evenodd" d="${ring}"/><path fill="${NIGHT}" d="${hole}"/>
    </g></g></svg>`;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage();
async function png(size, plate) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${icon(size, plate)}`);
  return page.screenshot({ omitBackground: true });
}

// Mac：每种大小前面写上四个字母的代号和长度
const chunks = [];
for (const [type, size] of [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]) {
  const image = await png(size, 824 / 1024);
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(image.length + 8, 4);
  chunks.push(head, image);
}
const total = Buffer.alloc(8);
total.write('icns', 0, 'latin1');
total.writeUInt32BE(chunks.reduce((sum, chunk) => sum + chunk.length, 8), 4);
writeFileSync(path.join(ROOT, 'desktop/AppIcon.icns'), Buffer.concat([total, ...chunks]));

// Windows：开头一张目录，后面接着图
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = [];
for (const size of sizes) images.push(await png(size, 1));
const table = Buffer.alloc(6 + 16 * sizes.length);
table.writeUInt16LE(1, 2);
table.writeUInt16LE(sizes.length, 4);
let offset = table.length;
sizes.forEach((size, index) => {
  const entry = 6 + 16 * index;
  table.writeUInt8(size % 256, entry);
  table.writeUInt8(size % 256, entry + 1);
  table.writeUInt16LE(1, entry + 4);
  table.writeUInt16LE(32, entry + 6);
  table.writeUInt32LE(images[index].length, entry + 8);
  table.writeUInt32LE(offset, entry + 12);
  offset += images[index].length;
});
writeFileSync(path.join(ROOT, 'windows/AppIcon.ico'), Buffer.concat([table, ...images]));
await browser.close();

// 安卓：108 见方的画布，系统只保证中间 66 的圆看得见
const front = mark(100, 47, 61, 0.0605, 2);
writeFileSync(path.join(ROOT, 'android/app/src/main/res/drawable/icon_front.xml'), `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 frontend/apps/icon.mjs 生成，不要手改 -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="${INK}" android:pathData="${front.rays}" />
    <path android:fillColor="${INK}" android:fillType="evenOdd" android:pathData="${front.ring}" />
</vector>
`);

// 界面左上角
const small = mark(60, 32, 66, 0.108);
writeFileSync(path.join(ROOT, 'frontend/src/app/Logo.tsx'), `// 由 frontend/apps/icon.mjs 生成，不要手改
export function Logo() {
  return (
    <svg className="brand-mark" viewBox="0 0 100 100" aria-hidden="true">
      <path d="${small.rays}" />
      <path fillRule="evenodd" d="${small.ring}" />
    </svg>
  );
}
`);
console.log('图标已生成');
