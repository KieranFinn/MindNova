const PALETTE_SIZE = 6;

/** 区域颜色：旧数据里存过的就用原来的，否则按 ID 固定分一个，每次打开都一样。 */
export function regionColor(region: { id: string; color: string | null }): string {
  if (region.color && /^#[0-9a-f]{6}$/i.test(region.color)) return region.color;
  let hash = 0;
  for (const char of region.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `var(--region-${(hash % PALETTE_SIZE) + 1})`;
}
