import { useState, type ReactNode } from 'react';
import { inertRef, usePresent } from './Linger';

/** 只在首次展开后挂载正文。收起途中反向展开时保留原内容和位置。 */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  if (!usePresent(open)) return null;
  return <div className="fold" aria-hidden={!open} ref={inertRef(!open)}>
    <div>{children}</div>
  </div>;
}

/** 知识条目保留选择与位置。回执、图解和练习清单收起后释放，折返时沿用当前内容。 */
export function LazyDetails({ title, className, release, children }: {
  title: ReactNode; className?: string; release?: boolean; children: ReactNode | ((closing: boolean) => ReactNode);
}) {
  const [shown, show] = useState(false);
  const present = usePresent(shown);
  return <details className={className} onToggle={shown && !release ? undefined : event => show(event.currentTarget.open)}>
    <summary>{title}</summary>
    {present && (typeof children === 'function' ? children(!shown) : children)}
  </details>;
}
