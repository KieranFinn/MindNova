import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { WindowRows } from '../../shared/WindowRows';

export function ChoiceRows<T extends { id: string }>({ rows, children, query, parents }: {
  rows: T[];
  children: (item: T) => ReactNode;
  query?: string;
  parents?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query]);
  return <ul ref={list} role="list" className={parents ? 'view-choices parents' : 'view-choices'}>
    <WindowRows list={list} rows={rows} pitch={parents ? 92 : 44} keep={[0, rows.length - 1]} spacer="li">
      {(item, index, total) => <li key={item.id} aria-setsize={total} aria-posinset={total ? index + 1 : undefined}>{children(item)}</li>}
    </WindowRows>
  </ul>;
}

export function TopicSelection({ rows, picked, onChange, disabled }: {
  rows: { id: string; title: string }[];
  picked: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const selected = new Set(picked);
  return <ChoiceRows rows={rows}>{item => <label className="view-member">
    <input type="checkbox" disabled={disabled} checked={selected.has(item.id)}
      onChange={event => onChange(event.target.checked ? [...picked, item.id] : picked.filter(id => id !== item.id))} />
    {item.title}
  </label>}</ChoiceRows>;
}
