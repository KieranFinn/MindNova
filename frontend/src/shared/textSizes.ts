import { preferences } from './preferences.ts';

const key = 'mindnova.textSizes.v1';
export const defaultSizes = { left: 100, chat: 100, right: 100, study: 100 };
type TextZone = keyof typeof defaultSizes;
export const zones = Object.keys(defaultSizes) as TextZone[];
export const minimum = 80, maximum = 150, increment = 5;

/** 各区使用原有字号的百分比。局部坏值只影响该区。 */
export function readSizes() {
  const sizes = { ...defaultSizes };
  try {
    const saved = JSON.parse(preferences.getItem(key) ?? '{}');
    for (const zone of zones) {
      const n = saved?.[zone];
      if (Number.isInteger(n) && n >= minimum && n <= maximum && n % increment === 0) sizes[zone] = n;
    }
  } catch { /* 保留原排版 */ }
  return sizes;
}

export function applySizes(page: Document, sizes = readSizes()) {
  const { style } = page.body;
  for (const zone of zones) {
    const prop = '--size-' + zone;
    const value = sizes[zone] === 100 ? '' : String(sizes[zone] / 100);
    if (style.getPropertyValue(prop) === value) continue;
    style.setProperty(prop, value);
    if (zone === 'study') page.dispatchEvent(new Event('mindnova:study-size'));
  }
  // 图谱的节点外框固定，放大时限制标题行数，避免压到上下节点。
  page.body.toggleAttribute('data-large-map-text', sizes.right > 100);
}

export function saveSizes(sizes: typeof defaultSizes) {
  if (zones.every(zone => sizes[zone] === 100)) preferences.removeItem(key);
  else preferences.setItem(key, JSON.stringify(sizes));
  applySizes(document, sizes);
}
