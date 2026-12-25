import { useLayoutEffect, useRef, useState } from 'react';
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
 * 向上抽象。点下去的那一刻，每个起点就往上伸出一条线，汇到一个呼吸的圆；找到了，圆的位置就是那个主题。
 * 和图谱上将要变成的样子一致。
 */
export function Converge({ titles, preview, searching }: ConvergeProps) {
  const box = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLDivElement>(null);
  const [threads, setThreads] = useState<string[]>([]);
  const linked = searching || Boolean(preview?.parent);

  // 线要接到每个标题的头顶，标题会换行，只能量出来
  useLayoutEffect(() => {
    if (!linked || !box.current) return;
    const measure = () => {
      const area = box.current?.getBoundingClientRect();
      const top = peak.current?.getBoundingClientRect();
      if (!area || !top) return;
      const [x, y] = [top.left + top.width / 2 - area.left, top.bottom - area.top];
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
  }, [linked, searching]);

  return (
    <div className={`converge ${linked ? 'linked' : ''}`} ref={box}>
      {linked && (
        <svg className="converge-threads" aria-hidden="true">
          {threads.map((path, index) => <path key={index} d={path} pathLength={1} />)}
        </svg>
      )}
      <div ref={peak}>
        {searching && <p className="converge-core" role="status">正在寻找它们的联系…<i aria-hidden="true" /></p>}
        {preview && (
          <div className="abstraction-result">
            <strong>{preview.parent ?? '暂未找到共同主题'}</strong>
            <p>{preview.reason}</p>
          </div>
        )}
      </div>
      <div className="root-preview">
        {!linked && <div className="muted">当前全部起点 · {titles.length}</div>}
        <div className="root-topics">
          {titles.map((title, index) => <span key={`${title}-${index}`} data-root>{title}</span>)}
          {preview?.siblings.map((title) => <span key={title} className="suggestion">{title} · 待探索</span>)}
        </div>
      </div>
    </div>
  );
}
