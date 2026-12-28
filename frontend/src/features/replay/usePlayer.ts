import { useLayoutEffect, useRef, useState } from 'react';
import { useEvent } from '../../shared/useEvent';
import { useLeaving } from '../../shared/Linger';
import { calm, timing } from '../../shared/motion';
import { windowShown } from '../../shared/shell';
import { stayOn } from './frames';

export const SPEEDS = [1, 2, 4, 0.5];

/** 只计入前台播放时间。暂停、切回窗口或换挡时都从这一步原有的进度继续。 */
export function usePlayer(count: number, start?: number) {
  const last = count - 1;
  const [index, setIndex] = useState(Math.max(0, Math.min(last, start ?? 0)));
  const [mode, setMode] = useState<'play' | 'pause' | 'scrub'>(() =>
    start === undefined && count > 1 && !calm() ? 'play' : 'pause');
  const [speed, setSpeed] = useState(1);
  const leaving = useLeaving();
  const running = mode === 'play' && index < last && !leaving;
  const interval = stayOn(count);
  const clock = useRef({ index, elapsed: 0 });

  useLayoutEffect(() => {
    if (clock.current.index !== index) clock.current = { index, elapsed: 0 };
    if (!running) return;
    const step = clock.current;
    let timer: number | undefined;
    let began = 0;
    const stop = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      step.elapsed += (performance.now() - began) * speed;
    };
    const resume = () => {
      if (!windowShown()) return stop();
      if (timer !== undefined) return;
      began = performance.now();
      timer = window.setTimeout(() => {
        if (!windowShown()) return stop();
        timer = undefined;
        setIndex(at => at === index ? at + 1 : at);
      }, Math.max(0, interval - step.elapsed) / speed);
    };
    resume();
    window.addEventListener('visibilitychange', resume);
    return () => { stop(); window.removeEventListener('visibilitychange', resume); };
  }, [running, index, interval, speed]);

  const seek = useEvent((next: number, action: 'pause' | 'scrub' = 'pause') => {
    setMode(action);
    setIndex(Math.max(0, Math.min(last, next)));
  });
  const toggle = useEvent(() => {
    if (index >= last) setIndex(0);
    setMode(running ? 'pause' : 'play');
  });
  const changeSpeed = useEvent(() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]));
  // 给每一步留下稳定可读的时间，快放时上一段位移必须在下一步之前结束。
  const glide = mode === 'scrub' ? 0 : running ? Math.min(timing.travel, interval * .72 / speed) : timing.move;
  return { index, playing: running, speed, seek, toggle, changeSpeed, glide };
}
