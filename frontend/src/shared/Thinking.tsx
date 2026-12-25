/**
 * 等待：一个会呼吸的圆，加一句话说明在等什么。全项目的等待都长这样。
 * 人点出来的，点下去就要看到；只是翻页时的读取用 late，晚一点才出现，读得快就看不到它，不会闪一下。
 */
export function Thinking({ label, late }: { label: string; late?: boolean }) {
  return <p className={`thinking ${late ? 'late' : ''}`} role="status"><i aria-hidden="true" />{label}</p>;
}
