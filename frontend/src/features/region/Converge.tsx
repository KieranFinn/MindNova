import { useLayoutEffect, useRef, useState } from 'react';
import { Thinking } from '../../shared/Thinking';
import type { AbstractionPreview } from '../../shared/types';

interface ConvergeProps {
  titles: string[];
  preview: AbstractionPreview | null;
  /** 正在请模型寻找联系。 */
  searching: boolean;
}

/** 再多就成一团线了。 */
const MOST_THREADS = 9;

/** 向上抽象：上面是找到的主题，下面是全部起点，找到了就用线连起来，和图谱上将要变成的样子一致。 */
export function Converge({ titles, preview, searching }: ConvergeProps) {
  const box = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLDivElement>(null);
  const [threads, setThreads] = useState<string[]>([]);
  const found = Boolean(preview?.parent);

  // 线要接到每个标题的头顶，标题会换行，只能量出来
  useLayoutEffect(() => {
    if (!found || !box.current) return;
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
        return `M${x},${y}C${x},${middle} ${fromX},${middle} ${fromX},${fromY}`;
      }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [found]);

  return (
    <div className={`converge ${found ? 'found' : ''}`} ref={box}>
      {found && <svg className="converge-threads" aria-hidden="true">{threads.map((path, index) => <path key={index} d={path} />)}</svg>}
      {searching && <Thinking label="正在寻找它们的联系…" />}
      {preview && (
        <div className="abstraction-result" ref={peak}>
          <strong>{preview.parent ?? '暂未找到共同主题'}</strong>
          <p>{preview.reason}</p>
        </div>
      )}
      <div className="root-preview">
        {!found && <div className="muted">当前全部起点 · {titles.length}</div>}
        <div className="root-topics">
          {titles.map((title, index) => <span key={`${title}-${index}`} data-root>{title}</span>)}
          {preview?.siblings.map((title) => <span key={title} className="suggestion">{title} · 待探索</span>)}
        </div>
      </div>
    </div>
  );
}
