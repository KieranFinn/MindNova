import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { symbols } from '../../shared/playback';
import { singlePress } from '../../shared/keyboard';
import { clockTime, dayLabel } from '../../shared/time';
import type { Frame } from './frames';
import { markers } from './markers';
import type { usePlayer } from './usePlayer';

interface TimelineProps {
  frames: Frame[];
  player: ReturnType<typeof usePlayer>;
}

function Icon({ name }: { name: keyof typeof symbols }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={symbols[name]} /></svg>;
}

export function Timeline({ frames, player }: TimelineProps) {
  const { index, playing, speed, seek, toggle, changeSpeed } = player;
  const last = frames.length - 1;
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = track.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const marks = useMemo(() => markers(frames, width).map(({ seq, position, tone }) => (
    <i key={seq} className={'tone-' + tone} style={{ left: position / (last || 1) * 100 + '%' }} />
  )), [frames, width, last]);
  const days = useMemo(() => {
    const labels: Array<{ text: string; left: number }> = [];
    let previous = '';
    frames.forEach(({ step }, i) => {
      const text = dayLabel(step.at);
      if (text !== previous) labels.push({ text, left: i / (last || 1) });
      previous = text;
    });
    return labels;
  }, [frames, last]);
  const labels = useMemo(() => {
    let end = 0;
    return days.map(({ text, left }) => {
      const length = text.length * 10;
      const x = Math.min(left * width, width - length);
      if (x < end) return null;
      end = x + length + 12;
      return <span key={left} style={{ left: x }}>{text}</span>;
    });
  }, [days, width]);
  const current = frames[index];
  const icon = playing ? 'pause' : index >= last ? 'restart' : 'play';
  const label = playing ? '暂停' : index >= last ? '重新播放' : '播放';
  const progress = index / (last || 1);

  return (
    <div className="timeline">
      <div className="timeline-buttons" role="group" aria-label="回放控制">
        <button className="icon-button" disabled={!index} onClick={() => seek(index - 1)} aria-label="上一步"><Icon name="back" /></button>
        <button className="button primary timeline-play" disabled={!last} autoFocus onClick={toggle} onKeyDown={singlePress} aria-label={label}>
          <Icon key={icon} name={icon} /><span>{label}</span>
        </button>
        <button className="icon-button" disabled={index >= last} onClick={() => seek(index + 1)} aria-label="下一步"><Icon name="next" /></button>
        <button className="small-button" onClick={changeSpeed} onKeyDown={singlePress} aria-label={`播放速度 ${speed} 倍，点一下换一档`}>{speed}×</button>
      </div>
      <div className="timeline-track">
        <div ref={track} className="timeline-marks" aria-hidden="true">
          <span className="timeline-fill" style={{ transform: `scaleX(${progress})` }} />
          {marks}
          <span className="timeline-pointer" style={{ transform: `translateX(${progress * 100}%)` }} />
        </div>
        <input type="range" aria-label="时间轴"
          aria-valuetext={`第 ${index + 1} 步，共 ${frames.length} 步：${current.headline}`}
          min={0} max={last} value={index} onPointerDown={() => seek(index, 'scrub')}
          onChange={event => seek(event.currentTarget.valueAsNumber, 'scrub')} />
        <div className="timeline-days" aria-hidden="true">{labels}</div>
      </div>
      <p className="timeline-where"><strong>{index + 1}</strong> / {frames.length} 步<span>{dayLabel(current.step.at)} {clockTime(current.step.at)}</span></p>
    </div>
  );
}
