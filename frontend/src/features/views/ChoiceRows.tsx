import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { WindowRows } from '../../shared/WindowRows';

export function ChoiceRows<T extends { id: string }>({ rows, children, query }: {
  rows: T[];
  children: (item: T) => ReactNode;
  query?: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query]);
  return <ul ref={list} role="list" className="view-choices">
    <WindowRows list={list} rows={rows} pitch={44} keep={[0, rows.length - 1]} spacer="li">
      {(item, index, total) => <li key={item.id} aria-setsize={total} aria-posinset={total ? index + 1 : undefined}>{children(item)}</li>}
    </WindowRows>
  </ul>;
}
