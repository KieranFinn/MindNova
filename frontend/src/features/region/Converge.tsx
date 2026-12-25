import { useLayoutEffect, useRef, useState } from 'react';
import { Nova } from '../../shared/Nova';
import type { AbstractionPreview } from '../../shared/types';

interface ConvergeProps {
  titles: string[];
  preview: AbstractionPreview | null;
  /** 正在请模型寻找联系。 */
  searching: boolean;
}

/** 再多就成一团线了。 */
const MOST_THREADS = 9;

/**
 * 向上抽象：每个起点各放出一缕光，往上汇到一处；找到共同主题，那一处就绽开成它的名字。
 * 等多久放多久，模型不返回就一直在往上汇。
 */
export function Converge({ titles, preview, searching }: ConvergeProps) {
  const box = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLDivElement>(null);
  const [threads, setThreads] = useState<string[]>([]);
  const open = searching || Boolean(preview);
  const found = Boolean(preview?.parent);

  // 线要接到每个标题的头顶，标题会换行，只能量出来
  useLayoutEffect(() => {
    if (!open || !box.current) return;
    const measure = () => {
      const area = box.current?.getBoundingClientRect();
      const top = peak.current?.getBoundingClientRect();
      if (!area || !top) return;
      const [x, y] = [top.left + top.width / 2 - area.left, top.bottom - area.top - (found ? 0 : top.height / 2)];
      const chips = [...box.current!.querySelectorAll('[data-root]')].slice(0, MOST_THREADS);
      setThreads(chips.map((chip) => {
        const rect = chip.getBoundingClientRect();
        const [fromX, fromY] = [rect.left + rect.width / 2 - area.left, rect.top - area.top];
        const middle = (fromY + y) / 2;
        return `M${fromX},${fromY}C${fromX},${middle} ${x},${middle} ${x},${y}`;
      }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [open, found, titles.length]);

  return (
    <div className={`converge ${open ? 'open' : ''} ${searching ? 'searching' : ''} ${found ? 'found' : ''}`} ref={box}>
      <svg className="converge-threads" aria-hidden="true">
        {open && (searching || found) && threads.map((path, index) => (
          <g key={index} style={{ animationDelay: `${index * 90}ms` }}>
            <path d={path} />
            {searching && <path className="edge-comet" d={path} pathLength={1} style={{ animationDelay: `${index * 170}ms` }} />}
          </g>
        ))}
      </svg>
      <div className="converge-peak" ref={peak}>
        {searching && <Nova mode="gather" energy={0.85} />}
        {preview && (
          <div className="abstraction-result">
            {found && <Nova mode="burst" />}
            <strong>{preview.parent ?? '暂未找到共同主题'}</strong>
            <p>{preview.reason}</p>
          </div>
        )}
      </div>
      <div className="root-preview">
        <div className="muted">{found ? '归入这个主题的节点' : `当前全部起点 · ${titles.length}`}</div>
        <div className="root-topics">
          {titles.map((title, index) => <span key={`${title}-${index}`} data-root>{title}</span>)}
          {preview?.siblings.map((title, index) => (
            <span key={title} className="suggestion" style={{ animationDelay: `${420 + index * 130}ms` }}>{title} · 待探索</span>
          ))}
        </div>
      </div>
    </div>
  );
}
