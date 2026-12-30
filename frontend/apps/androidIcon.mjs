// 启动图和页面共用几何与光照。只有系统自适应图标绘制绿底。
import { readFileSync, writeFileSync } from 'node:fs';

const resources = '../../android/app/src/main/res/';
const put = (path, text) => {
  const file = new URL(path, import.meta.url);
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8') !== text) throw Error('请运行 node frontend/apps/androidIcon.mjs 更新 ' + path);
  } else writeFileSync(file, text);
};
const paints = {
  band: ['linear', [6, 45, 94, 55], ['#326e66', '#88dbca', '#ecfff9', '#68caba', '#216e68']],
  rim: ['linear', [9, 52, 91, 49], ['#178076', '#c6f7e8', '#fffdf5', '#85d5c6', '#258378']],
  globe: ['radial', [43, 40, 31], ['#fffef3', '#e8fff2', '#9ee2cc', '#3b9688', '#164f50']],
  moon: ['radial', [79, 16, 14], ['#fff7d3', '#ffd084', '#f3a14c', '#aa5026']],
};
const circle = (x, y, r) => `M${x-r} ${y}a${r} ${r} 0 1 0 ${r*2} 0a${r} ${r} 0 1 0 ${-r*2} 0Z`;
// 椭圆前后两段独立绘制。前沿掠过主星下缘，远侧从星体后方经过。
const shapes = [
  ['#165b55', 'M5 50C5 22 95 22 95 50L90 50C90 28 10 28 10 50Z', true],
  ['band', 'M5 50C5 21 95 21 95 50L91 50C91 26.5 9 26.5 9 50Z', true],
  ['#205e59', circle(50, 50, 19.8)],
  ['globe', circle(50, 49.7, 19.1)],
  ['#145951', 'M5 49C5 78 95 78 95 49L90 49C90 69 10 69 10 49Z', true],
  ['rim', 'M5 49C5 76 95 76 95 49L91 49C91 68 9 68 9 49Z', true],
  ['#965124', circle(81.8, 19.5, 9.2)],
  ['moon', circle(81.8, 19.1, 8.6)],
];
const defs = Object.entries(paints).map(([id,[kind,p,colors]]) => {
  const [x,y,r,b] = p;
  const at = kind === 'linear' ? `x1="${x}" y1="${y}" x2="${r}" y2="${b}"` : `cx="${x}" cy="${y}" r="${r}"`;
  return `    <${kind}Gradient id="${id}" gradientUnits="userSpaceOnUse" ${at}>` +
    colors.map((c,i) => `<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('') + `</${kind}Gradient>`;
});
const paths = shapes.map(([color,d,tilt]) =>
  `  <path${tilt ? ' transform="rotate(-36 50 50)"' : ''} fill="${paints[color] ? 'url(#'+color+')' : color}" d="${d}"/>`);
const note = '<!-- 由 frontend/apps/androidIcon.mjs 生成 -->';
put('../src/app/Orbit.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  ${note}
  <defs>
${defs.join('\n')}
  </defs>
${paths.join('\n')}
</svg>
`);
function paint(color) {
  if (!paints[color]) return '';
  const [kind,[x,y,r,b],colors] = paints[color];
  const at = kind === 'linear'
    ? `android:startX="${x}" android:startY="${y}" android:endX="${r}" android:endY="${b}"`
    : `android:centerX="${x}" android:centerY="${y}" android:gradientRadius="${r}"`;
  return `<aapt:attr name="android:fillColor">
        <gradient android:type="${kind}" ${at}>
${colors.map((c,i) => `          <item android:offset="${i/(colors.length-1)}" android:color="${c}" />`).join('\n')}
        </gradient>
      </aapt:attr>`;
}
const vectors = shapes.map(([color,d,tilt]) => {
  const g = paint(color);
  const path = `<path android:pathData="${d}"` + (g ? `>\n      ${g}\n    </path>` : ` android:fillColor="${color}" />`);
  return tilt ? `    <group android:pivotX="50" android:pivotY="50" android:rotation="-36">${path}</group>` : '    '+path;
});
// 108dp 自适应图标的前景需在中央直径 66dp 的范围内。
put(resources+'drawable/icon_front.xml', `<?xml version="1.0" encoding="utf-8"?>
${note}
<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp" android:height="108dp" android:viewportWidth="180" android:viewportHeight="180">
  <group android:translateX="40" android:translateY="40">
${vectors.join('\n')}
  </group>
</vector>
`);
