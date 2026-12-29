import { timing } from '../../shared/motion.ts';
import type { Entrance } from './stage.ts';

export interface Growth { at: number; line: number; open: number; scale: number }
export const GROWTH_TIME = 1540;
const clamp = (value: number) => Math.max(0,Math.min(1,value));
const smooth = (p:number) => p*p*(3-2*p);
const spring = (p:number) => p >= 1 ? 1 : 1 - (1+6*p)*Math.exp(-8*p)*Math.cos(3.15*p);

/** 使用同一时间轴，后来抵达的节点不会重启前一条线。快速回放时等比压缩。 */
export function scheduleGrowth(kind:Entrance, now:number, beat:number, index:number): Growth {
  const scale = Math.min(1,beat/GROWTH_TIME);
  const at = now + Math.min(3,index)*145*scale;
  const line = (kind === 'appear' ? 0 : kind === 'rise' ? 578 : 510)*scale;
  return { at, line, open:at+Math.max(0,line-28*scale), scale };
}
export const endOf = (g: Growth) => g.open + 523*g.scale;
export const stageBudget = (duration:number, replay:boolean) =>
  duration <= 0 ? 0 : replay ? Math.min(GROWTH_TIME,duration * 2.3) : duration >= timing.move ? GROWTH_TIME : duration;

export function travel(g:Growth,now:number) {
  const f = clamp((now-g.at)/g.line);
  const progress = .16*f + .84*smooth(f);
  const open = clamp((now-g.open)/(523*g.scale));
  return { progress, trace:.8*(1-smooth(clamp((f-.68)/.32))), dot:clamp(f*7)*(1-smooth(clamp(open*3.2))) };
}

// 只计算一次采样点。变形留给合成器，标题、点击选区和 React Flow 的连线端口不参与缩放。
const samples = Array.from({length:33},(_,i)=>i/32);
export const plateFrames = samples.map(p => ({
  opacity:smooth(clamp(p*4.2)), transform:`scale(${.055+.945*spring(p)},${.07+.93*spring(clamp(p*1.16))})`,
}));
export const typeFrames = samples.map(p => {
  const s=smooth(clamp((p-.15)/.72));
  return {opacity:s,transform:`translateY(${-5*(1-s)}px)`};
});
