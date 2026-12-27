import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { figureHost } from '../../shared/shell';

type Props = { label: string; children: (full: boolean, toggle: () => void) => ReactNode };

export function Viewport({ label, children }: Props) {
  const [host] = useState(figureHost);
  const [height, setHeight] = useState(0);
  const place = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLElement | null>(null);
  const full = height > 0;
  const toggle = () => {
    if (!full) {
      button.current = host.querySelector('[data-expand]');
      setHeight(Math.max(1, place.current?.offsetHeight ?? 1));
    } else setHeight(0);
  };
  useLayoutEffect(() => {
    const parent = place.current;
    const panel = sheet.current;
    if (!parent) return;
    if (full && panel) {
      panel.appendChild(host);
      panel.showModal();
      host.querySelector<HTMLElement>('[data-expand]')?.focus({ preventScroll: true });
    } else {
      parent.appendChild(host);
      button.current?.focus({ preventScroll: true });
    }
    return () => { panel?.close(); host.remove(); };
  }, [full, host]);
  return <>
    <div ref={place} style={full ? { height } : undefined} />
    {full && <dialog ref={sheet} aria-label={label} className="figure-sheet"
      onCancel={e => { e.preventDefault(); setHeight(0); }}
      onClose={e => { if (!e.currentTarget.open) setHeight(0); }} />}
    {createPortal(children(full, toggle), host)}
  </>;
}
