import type { Light, Stage } from '../intent/lights';

type Frame = [at:number, value:number];
// 与 composerAction.css、sideLights.css 的关键帧一一对应。改一处要改两处。
const once:Record<string,Frame[]> = {
  drift:[[0,0],[.12,1],[.4,.84],[.67,1],[1,0]],
  edge:[[0,0],[.24,1],[.45,.96],[1,0]],
  swell:[[0,0],[.45,1],[1,0]],
  settle:[[0,.85],[1,.5]],
};
const breath:Frame[] = [[0,.32],[.47,1],[1,.32]];

function sample(frames:Frame[], phase:number) {
  const next = frames.findIndex(([at])=>at >= phase);
  if (next <= 0) return frames[next < 0 ? frames.length-1 : 0][1];
  const [from,a] = frames[next-1], [to,b] = frames[next];
  const t = (phase-from)/(to-from);
  return a+(b-a)*t*t*(3-2*t);
}

/** 灯亮起 elapsed 毫秒后的亮度，0 到 1。发送键在吸气，桌宠也在吸气。 */
export function glow({ stage, motion, ms, strength }:Pick<Light,'motion'|'ms'|'strength'> & { stage:Stage }, elapsed:number) {
  const phase = Math.max(0,elapsed)/ms, edge = stage === 'left' || stage === 'right';
  const drift = stage === 'first' || stage === 'second', short = edge || drift;
  const level = motion === 'steady' ? (stage === 'idle' ? .32 : .6)
    : motion === 'breath' ? (short ? sample(once.swell,Math.min(1,phase)) : sample(breath,phase%1))
    : sample(edge ? once.edge : drift ? once.drift : once.settle,Math.min(1,phase));
  return level*strength/100;
}
