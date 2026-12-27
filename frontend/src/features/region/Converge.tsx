import { useLayoutEffect, useRef, useState } from 'react';
import type { AbstractionPreview } from '../../shared/types';

interface ConvergeProps {
  titles: string[];
  preview: AbstractionPreview | null;
  /** 正在请模型寻找联系。 */
  searching: boolean;
}

const MOST_THREADS = 9;

/** 起点同排时各有一根线。多排和可滚动的清单一起连到总数，线始终留在标题之间。 */
export function Converge({ titles, preview, searching }: ConvergeProps) {
  const topics = useRef<HTMLDivElement>(null);
  const gap = useRef<SVGSVGElement>(null);
  const [layout, setLayout] = useState({ grouped: false, scrolls: false, threads: [] as string[] });
  const linked = searching || Boolean(preview?.parent);
  const suggestions = preview?.siblings.length ?? 0;

  useLayoutEffect(() => {
    const list = topics.current;
    if (!list) return;
    const measure = () => {
      const scrolls = list.scrollHeight > list.clientHeight + 1;
      const area = gap.current?.getBoundingClientRect();
      if (!area) {
        setLayout({ grouped: false, scrolls, threads: [] });
        return;
      }
      const many = scrolls || titles.length + suggestions > MOST_THREADS;
      const rects = many ? [] : [...list.children].map(chip => chip.getBoundingClientRect());
      const grouped = many || rects.some(rect => Math.abs(rect.top - rects[0].top) > 1);
      const x = area.width / 2;
      const mid = area.height / 2;
      const starts = grouped ? [x] : rects.map(rect => rect.left + rect.width / 2 - area.left);
      const threads = starts.map(start => `M${start},${area.height}C${start},${mid} ${x},${mid} ${x},0`);
      setLayout({ grouped, scrolls, threads });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (gap.current) observer.observe(gap.current);
    return () => observer.disconnect();
  }, [linked, searching, titles.length, suggestions]);

  const label = `当前全部起点 · ${titles.length}`;
  return (
    <div className={`converge ${linked ? 'linked' : ''}`}>
      {searching && <p className="converge-core" role="status">正在寻找它们的联系…<i aria-hidden="true" /></p>}
      {preview && (
        <div className="abstraction-result" role="status">
          <strong>{preview.parent ?? '暂未找到共同主题'}</strong>
          <p>{preview.reason}</p>
        </div>
      )}
      {linked && (
        <svg ref={gap} className="converge-threads" aria-hidden="true">
          {layout.threads.map((path, index) => index < titles.length
            ? <path key={index} d={path} pathLength={1} />
            : <path key={index} d={path} className="virtual" />)}
        </svg>
      )}
      <div className="root-preview">
        {(!linked || layout.grouped) && <div className="root-summary muted">
          {suggestions ? `1 个起点 · ${suggestions} 个待探索方向` : label}{layout.scrolls && ' · 可滚动查看'}
        </div>}
        <div ref={topics} className="root-topics" role="group" aria-label={suggestions ? '当前起点和待探索方向' : label}
          tabIndex={layout.scrolls ? 0 : undefined}>
          {titles.map((title, index) => <span key={`${title}-${index}`} data-root>{title}</span>)}
          {preview?.siblings.map((title) => <span key={title} className="suggestion">{title} · 待探索</span>)}
        </div>
      </div>
    </div>
  );
}
