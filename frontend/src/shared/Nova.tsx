import { useEffect, useRef } from 'react';
import { calm } from './motion';
import { BURST_SECONDS, draw, motes, type Palette, type Scene } from './nova';

interface NovaProps {
  /** idle 静静地转；gather 往里聚；burst 绽开一次就停。 */
  mode: Scene['mode'];
  /** 聚了多少，0 到 1。中间会自己过渡，不会一跳一跳。 */
  energy?: number;
  className?: string;
}

const DUST = motes(240);

function paletteOf(element: HTMLElement): Palette {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return { accent: read('--accent'), ink: read('--ink'), spark: read('--warn'), ground: read('--card') };
}

/** 装饰，不传达信息；旁边要另有文字说明在等什么。关掉动画的人看到的是静止的一帧。 */
export function Nova({ mode, energy = 0, className = '' }: NovaProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wanted = useRef(energy);
  const reached = useRef(mode === 'burst' ? 1 : 0);
  useEffect(() => { wanted.current = energy; }, [energy]);

  useEffect(() => {
    const element = canvas.current;
    const pen = element?.getContext('2d');
    if (!element || !pen) return;
    const began = performance.now();
    const still = calm();
    let palette = paletteOf(element);
    let [frame, count, before] = [0, 0, began];
    const paint = (now: number) => {
      const { clientWidth: width, clientHeight: height } = element;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
        element.width = Math.round(width * ratio);
        element.height = Math.round(height * ratio);
      }
      if (count % 40 === 0) palette = paletteOf(element); // 中途换了主题，颜色跟着换
      count += 1;
      reached.current += (wanted.current - reached.current) * (1 - Math.exp(-(now - before) / 700));
      before = now;
      const since = (now - began) / 1000;
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      const scene: Scene = mode === 'burst' ? { mode, since } : { mode, energy: still ? wanted.current : reached.current };
      draw(pen, DUST, palette, now / 1000, scene, width, height);
      if (still || (mode === 'burst' && since > BURST_SECONDS)) return;
      frame = requestAnimationFrame(paint);
    };
    paint(began);
    return () => cancelAnimationFrame(frame);
  }, [mode]);

  return <canvas ref={canvas} className={`nova ${className}`} aria-hidden="true" />;
}
