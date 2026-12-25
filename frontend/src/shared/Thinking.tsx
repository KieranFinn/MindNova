/** 等待：一个会呼吸的圆，加一句话说明在等什么。全项目的等待都长这样。 */
export function Thinking({ label }: { label: string }) {
  return <p className="thinking" role="status"><i aria-hidden="true" />{label}</p>;
}
