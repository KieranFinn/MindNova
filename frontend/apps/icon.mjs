// 画标志，再做成三个系统的图标和界面里用的那一份。只有想改标志时才需要运行：
//   cd frontend && node apps/icon.mjs
// 图形：一个圆，朝右上开一道口，一颗星从里面飞出去。光只从星来，离它越远越暗。
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..', '..');
const NIGHT = '#06090b', STAR = '#ffffff', K = Math.SQRT1_2;
// 100 见方里的尺寸：外圆半径 36；内圆小一些，往左下偏，圆就朝着开口越来越厚
const R = 36, HOLE = 23.5, SHIFT = 5, GAP = 19, BALL = 8.5, AWAY = 45;
const CX = 50 - (AWAY * K + BALL - R) / 2, CY = 100 - CX;
const STAR_AT = [CX + AWAY * K, CY - AWAY * K];

const round = (value, digits = 2) => Number(value.toFixed(digits));

/** 圆和星的轮廓。place 决定画在哪儿、多大：[x, y, 倍数]。 */
function outline([x, y, scale] = [0, 0, 1]) {
  // u 沿着开口往右上，v 横着跨过开口；along、across 是离圆心多远
  const at = (along, across) => `${round(x + (CX + (along + across) * K) * scale)},${round(y + (CY + (across - along) * K) * scale)}`;
  const outer = Math.sqrt(R ** 2 - (GAP / 2) ** 2), inner = Math.sqrt(HOLE ** 2 - (GAP / 2) ** 2) - SHIFT;
  const [big, small, ball] = [R, HOLE, BALL].map((radius) => round(radius * scale));
  const [starX, starY] = STAR_AT.map((value, index) => round((index ? y : x) + value * scale));
  return {
    ring: `M${at(outer, -GAP / 2)}A${big},${big} 0 1,0 ${at(outer, GAP / 2)}L${at(inner, GAP / 2)}A${small},${small} 0 1,1 ${at(inner, -GAP / 2)}Z`,
    star: `M${round(starX - ball)},${starY}a${ball},${ball} 0 1,0 ${2 * ball},0a${ball},${ball} 0 1,0 ${-2 * ball},0Z`,
    starAt: [starX, starY],
  };
}

/** 离星多远，圆上是什么颜色。按距离的平方变暗，多取几档，过渡里看不出台阶。 */
const REACH = 92;
const LIGHT = Array.from({ length: 17 }, (_, index) => {
  const part = index / 16, light = 1 / (1 + (part * REACH / 37) ** 2.3);
  const [from, to, t] = light > 0.5 ? [[96, 196, 170], [236, 255, 248], light * 2 - 1] : [[11, 54, 46], [96, 196, 170], light * 2];
  const color = from.map((value, channel) => Math.round(value + (to[channel] - value) * t).toString(16).padStart(2, '0'));
  return { part, color: `#${color.join('')}` };
});

/** 圆角方块的图标。plate 是方块占画布的多少：苹果规定四周留白，Windows 不用留。越小的图标，图形占得越满，也不画光晕。 */
function icon(size, plate) {
  const shown = size * plate, plain = shown < 40;
  const zoom = shown < 20 ? 1.06 : plain ? 1 : shown < 100 ? 0.9 : 0.8;
  const { ring, star, starAt: [x, y] } = outline();
  const edge = (1 - plate) * 50;
  const fading = (id, radius, stops) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${radius}">${stops}</radialGradient>`;
  const glow = Array.from({ length: 13 }, (_, index) => `<stop offset="${index / 12}" stop-color="#8fe6cf" stop-opacity="${round(0.5 * (1 - index / 12) ** 3.2, 4)}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">
    <defs><clipPath id="plate"><rect width="100" height="100" rx="22.5"/></clipPath><clipPath id="ring"><path d="${ring}"/></clipPath>
      ${fading('light', REACH, LIGHT.map(({ part, color }) => `<stop offset="${part}" stop-color="${color}"/>`).join(''))}
      ${fading('glow', BALL * 4, glow)}
      ${fading('edge', 78, '<stop offset=".22" stop-color="#02100d" stop-opacity="0"/><stop offset="1" stop-color="#02100d" stop-opacity=".62"/>')}
      ${fading('star', BALL, `<stop offset=".6" stop-color="${STAR}"/><stop offset="1" stop-color="#d3f8ec"/>`)}
      <filter id="soft" x="-30%" y="-30%" width="160%" height="160%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="2.6"/></filter></defs>
    <g transform="translate(${edge} ${edge}) scale(${plate})"><g clip-path="url(#plate)"><rect width="100" height="100" fill="${NIGHT}"/>
      <g transform="translate(50 50) scale(${zoom}) translate(-50 -50)">
        ${plain ? '' : `<circle cx="${x}" cy="${y}" r="${BALL * 4}" fill="url(#glow)"/>`}
        <g clip-path="url(#ring)"><rect x="-20" y="-20" width="140" height="140" fill="url(#light)"/>
          ${plain ? '' : `<g fill="none" stroke="url(#edge)" filter="url(#soft)"><circle cx="${CX - SHIFT * K}" cy="${CY + SHIFT * K}" r="${HOLE}" stroke-width="7"/><circle cx="${CX}" cy="${CY}" r="${R}" stroke-width="5"/></g>`}</g>
        <path d="${star}" fill="${plain ? STAR : 'url(#star)'}"/>
      </g></g></g></svg>`;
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

// 安卓：108 见方的画布，系统只保证中间 66 的圆看得见。单色图标只用轮廓，颜色由系统换
const size = 0.62, front = outline([54 - 50 * size, 54 - 50 * size, size]);
writeFileSync(path.join(ROOT, 'android/app/src/main/res/drawable/icon_front.xml'), `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 frontend/apps/icon.mjs 生成，不要手改 -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:pathData="${front.ring}">
        <aapt:attr name="android:fillColor">
            <gradient android:type="radial" android:centerX="${front.starAt[0]}" android:centerY="${front.starAt[1]}" android:gradientRadius="${round(REACH * size)}">
${LIGHT.filter((_, index) => index % 2 === 0).map(({ part, color }) => `                <item android:offset="${part}" android:color="${color}" />`).join('\n')}
            </gradient>
        </aapt:attr>
    </path>
    <path android:fillColor="${STAR}" android:pathData="${front.star}" />
</vector>
`);

// 界面左上角：圆用文字的颜色，星用主色
const flat = outline();
writeFileSync(path.join(ROOT, 'frontend/src/app/Logo.tsx'), `// 由 frontend/apps/icon.mjs 生成，不要手改
export function Logo() {
  return (
    <svg className="brand-mark" viewBox="6 6 88 88" aria-hidden="true">
      <path d="${flat.ring}" />
      <path className="brand-star" d="${flat.star}" />
    </svg>
  );
}
`);
console.log('图标已生成');
