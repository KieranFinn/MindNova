import assert from 'node:assert/strict';
import { parseFragment } from 'parse5';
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
const note = '<!-- 由 frontend/apps/androidIcon.mjs 生成 -->';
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

// 复用 Mac 的 SVG，启动页继续用上面的透明星球。108dp 自适应图层中央的 72dp 对应 36 个单位。
const source = readFileSync(new URL('../src/app/MindNova.svg', import.meta.url), 'utf8');
const svg = parseFragment(source).childNodes.find(node => node.tagName === 'svg');
const attr = (node, name) => node.attrs.find(a => a.name === name)?.value;
const shapesOf = node => node.childNodes.filter(s => s.tagName && s.tagName !== 'title');
const [plate, group] = shapesOf(svg);
assert.equal(attr(svg, 'viewBox'), '0 0 36 36');
assert.deepEqual(shapesOf(svg).map(s => s.tagName), ['rect', 'g']);
assert.deepEqual(shapesOf(group).map(s => s.tagName), ['ellipse', 'circle', 'circle']);
const [, angle] = attr(group, 'transform').match(/^rotate\(([-\d.]+) 18 18\)$/);
const color = (node, key) => {
  const value = attr(node, key);
  assert.match(value, /^#[\da-f]{6}$/i);
  return value;
};
const paths = shapesOf(group).map(node => {
  const x = Number(attr(node, 'cx')), y = Number(attr(node, 'cy'));
  const r = Number(attr(node, 'r'));
  const rx = r || Number(attr(node, 'rx')), ry = r || Number(attr(node, 'ry'));
  const stroke = Number(attr(node, 'stroke-width') ?? 0);
  assert.ok(rx > 0 && ry > 0 && (r > 0 || stroke > 0));
  // 最外点应在直径 66dp 的安全区内，换圆形桌面也不会裁到橙色小星。
  assert.ok((Math.hypot(x-18, y-18) + Math.max(rx, ry) + stroke/2) * 2 <= 33);
  const d = `M${x-rx},${y}A${rx},${ry} 0 1,0 ${x+rx},${y}A${rx},${ry} 0 1,0 ${x-rx},${y}Z`;
  const paint = stroke ? `strokeColor="${color(node,'stroke')}" android:strokeWidth="${stroke}"`
    : `fillColor="${color(node,'fill')}"`;
  return `    <path android:pathData="${d}" android:${paint} />`;
});
put(resources+'values/launcher.xml', `<?xml version="1.0" encoding="utf-8"?>
${note}
<resources>
    <color name="icon_background">${color(plate,'fill')}</color>
</resources>
`);
put(resources+'drawable/launcher_orbit.xml', `<?xml version="1.0" encoding="utf-8"?>
${note}
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="54" android:viewportHeight="54">
  <group android:translateX="9" android:translateY="9"
      android:pivotX="18" android:pivotY="18" android:rotation="${angle}">
${paths.join('\n')}
  </group>
</vector>
`);
