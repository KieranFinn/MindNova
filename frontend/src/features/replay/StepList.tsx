import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEvent } from '../../shared/useEvent';
import { toneOf, type Frame } from './frames';

interface ListProps {
  frames: Frame[];
  index: number;
  onSeek: (index: number) => void;
}

const ROW = 58;
const EXTRA = 10;
const LONG = 320;

/** 长记录只绘制窗口前后的步骤。保留滚动条总长度，时间轴跳步时在同一帧跟到新位置。 */
export const StepList = memo(function StepList({ frames, index, onSeek }: ListProps) {
  const list = useRef<HTMLOListElement>(null);
  const long = frames.length > LONG;
  const [range, setRange] = useState({ start: 0, end: 40 });
  const start = long ? range.start : 0;
  const end = long ? Math.min(frames.length, range.end) : frames.length;

  const measure = useEvent(() => {
    const element = list.current;
    if (!element || !element.clientHeight) return;
    const first = Math.max(0, Math.floor(element.scrollTop / ROW) - EXTRA);
    const last = Math.ceil((element.scrollTop + element.clientHeight) / ROW) + EXTRA;
    setRange((prev) => prev.start === first && prev.end === last ? prev : { start: first, end: last });
  });
  const reveal = useEvent(() => {
    const element = list.current;
    if (!element || !element.clientHeight) return;
    const top = index * ROW + parseFloat(getComputedStyle(element).paddingTop);
    const bottom = top + ROW;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
    measure();
  });

  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !long) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [long, measure, reveal]);
  useLayoutEffect(() => { if (long) reveal(); }, [index, long, reveal]);

  return (
    <ol ref={list} className={long ? 'replay-steps long' : 'replay-steps'} aria-label="全部步骤">
      {start > 0 && <li aria-hidden="true" style={{ height: start * ROW }} />}
      {frames.slice(start, end).map((frame, offset) => (
        <StepRow key={frame.step.seq} frame={frame} position={start + offset} current={start + offset === index}
          total={long ? frames.length : undefined} onSeek={onSeek} />
      ))}
      {end < frames.length && <li aria-hidden="true" style={{ height: (frames.length - end) * ROW }} />}
    </ol>
  );
});

const StepRow = memo(function StepRow({ frame, position, current, total, onSeek }: {
  frame: Frame; position: number; current: boolean; total?: number; onSeek: ListProps['onSeek'];
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!total && current) row.current?.scrollIntoView({ block: 'nearest' });
  }, [current, total]);
  const question = frame.step.kind === 'ask' && frame.step.texts[0];
  return (
    <li ref={row} aria-setsize={total} aria-posinset={total ? position + 1 : undefined} style={total ? { height: ROW } : undefined}>
      <button className={`tone-${toneOf(frame.step)}`} aria-current={current ? 'step' : undefined}
        title={total ? frame.headline : undefined} onClick={() => onSeek(position)}>
        <span>{frame.headline}</span>
        {question && <small>{question}</small>}
      </button>
    </li>
  );
});
