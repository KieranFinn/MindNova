import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clockTime, dayLabel } from '../../shared/time';
import type { Frame } from './frames';
import { markers } from './markers';
import type { usePlayer } from './usePlayer';

interface TimelineProps {
  frames: Frame[];
  player: ReturnType<typeof usePlayer>;
}

/** 两个日期标签至少隔这么远，占整条时间轴的百分比。 */
const LABEL_GAP = 12;

export function Timeline({ frames, player }: TimelineProps) {
  const { index, playing, speed, seek, toggle, changeSpeed } = player;
  const last = frames.length - 1;
  const at = (position: number) => (last ? (position / last) * 100 : 0);
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const marks = useMemo(() => markers(frames, width), [frames, width]);
  const days = useMemo(() => {
    const labels: Array<{ text: string; left: number }> = [];
    let previous = '';
    frames.forEach(({ step }, position) => {
      const text = dayLabel(step.at);
      const left = at(position);
      if (text !== previous && (!labels.length || left - labels[labels.length - 1].left >= LABEL_GAP)) labels.push({ text, left });
      previous = text;
    });
    return labels;
  }, [frames]);
  const current = frames[index];

  return (
    <div className="timeline">
      <div className="timeline-buttons">
        <button className="icon-button" disabled={!index} onClick={() => seek(index - 1)} aria-label="上一步">◀</button>
        <button className="button primary timeline-play" autoFocus onClick={toggle}>
          {playing ? '暂停' : index >= last ? '重新播放' : '播放'}
        </button>
        <button className="icon-button" disabled={index >= last} onClick={() => seek(index + 1)} aria-label="下一步">▶</button>
        <button className="small-button" onClick={changeSpeed} aria-label={`播放速度 ${speed} 倍，点一下换一档`}>{speed} 倍速</button>
      </div>
      <div className="timeline-track">
        <div ref={track} className="timeline-marks" aria-hidden="true">
          {marks.map(({ seq, position, tone }) => (
            <i key={seq} className={`tone-${tone}${position <= index ? ' done' : ''}`} style={{ left: `${at(position)}%` }} />
          ))}
        </div>
        <input
          type="range"
          aria-label="时间轴"
          aria-valuetext={`第 ${index + 1} 步，共 ${frames.length} 步：${current.headline}`}
          min={0}
          max={last}
          value={index}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <div className="timeline-days" aria-hidden="true">
          {days.map(({ text, left }) => <span key={`${text}-${left}`} className={left > 85 ? 'end' : undefined} style={{ left: `${left}%` }}>{text}</span>)}
        </div>
      </div>
      <p className="timeline-where"><strong>{index + 1}</strong> / {frames.length} 步<span>{dayLabel(current.step.at)} {clockTime(current.step.at)}</span></p>
    </div>
  );
}
