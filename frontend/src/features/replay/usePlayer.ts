import { useEffect, useState } from 'react';
import { useEvent } from '../../shared/useEvent';
import { stayOn } from './frames';

export const SPEEDS = [1, 2, 4, 0.5];

/** 打开就从第一步开始放，像录像一样；拖动或者点上一步、下一步就停住。 */
export function usePlayer(count: number) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(count > 1);
  const [speed, setSpeed] = useState(1);
  const last = count - 1;
  const running = playing && index < last;

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setIndex(index + 1), stayOn(count) / speed);
    return () => window.clearTimeout(timer);
  }, [running, index, count, speed]);

  const seek = useEvent((next: number) => {
    setPlaying(false);
    setIndex(Math.max(0, Math.min(last, next)));
  });
  const toggle = useEvent(() => {
    // 放完了再按一次，从头再来
    if (!running && index >= last) setIndex(0);
    setPlaying(!running);
  });
  const changeSpeed = useEvent(() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]));
  return { index, playing: running, speed, seek, toggle, changeSpeed };
}
