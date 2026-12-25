/** 等第一个字的时候：几粒微尘落进核里，核亮一下，再来。旁边的文字说明在等什么。 */
export function Thinking({ label }: { label: string }) {
  return (
    <span className="thinking">
      <span className="thinking-core" aria-hidden="true"><i /><i /><i /><b /></span>
      <span className="pulse">{label}</span>
    </span>
  );
}

/** 内容还没来，先画出它大概的样子。等得很短时不会出现，免得闪一下。 */
export function Skeleton({ lines = 3, label }: { lines?: number; label: string }) {
  return (
    <div className="skeleton" role="status">
      <span className="skeleton-label">{label}</span>
      {Array.from({ length: lines }, (_, index) => <i key={index} aria-hidden="true" />)}
    </div>
  );
}
