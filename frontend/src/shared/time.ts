const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 列表里用的相对时间：刚刚 / 5 分钟前 / 3 天前 / 2026-05-02。 */
export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const elapsed = now - new Date(iso).getTime();
  if (Number.isNaN(elapsed)) return '';
  if (elapsed < MINUTE) return '刚刚';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} 分钟前`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} 小时前`;
  if (elapsed < 30 * DAY) return `${Math.floor(elapsed / DAY)} 天前`;
  return new Date(iso).toLocaleDateString('sv-SE');
}

/** 时间轴上的日期：今年的只写月日。 */
export function dayLabel(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${date.getFullYear()}年${day}`;
}

export const clockTime = (iso: string) => {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};
