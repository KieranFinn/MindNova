import { calm, timing } from '../../shared/motion.ts';
import type { CameraTransition, View } from './contract.ts';

// 立体画面为底部读数略微上移。取景、投影和手势必须使用同一个原点。
export const sceneOriginY = .494;
export const short = (angle:number) => Math.atan2(Math.sin(angle),Math.cos(angle));

export function visiblePin(point?:{x:number;y:number},outside=false) {
  if (!point) return;
  const {x,y}=point;
  if (Number.isFinite(x+y) && (outside || x>=0 && x<=1 && y>=0 && y<=1)) return point;
}

export function samePose(a:View,b:View) {
  return Math.abs(a.x-b.x)+Math.abs(a.y-b.y)<1e-12 && a.zoom===b.zoom && a.yaw===b.yaw && a.pitch===b.pitch;
}

/** 平移与缩放共用进度，保证指向的锚点不漂移。旋转走最短弧。 */
export function between(target:View, transition?:CameraTransition) {
  if (!transition) return target;
  const {from,amount:t}=transition;
  return {...target,
    x:from.x+(target.x-from.x)*t, y:from.y+(target.y-from.y)*t,
    zoom:from.zoom+(target.zoom-from.zoom)*t,
    yaw:from.yaw+short(target.yaw-from.yaw)*t,
    pitch:from.pitch+short(target.pitch-from.pitch)*t,
  };
}

/** 按钮的目标立即生效，过渡从上次真正画出的视角续接。与播放器共用一条帧队列。 */
export class CameraMotion {
  private cue?: {from:View; start:number; focus:boolean};
  painted?: View;
  start(focus=false,target?:View) {
    const from=this.painted;
    this.cue = from && !(target && samePose(from,target)) && !calm()
      ? {from,start:performance.now(),focus} : undefined;
  }
  stop() {
    const view=this.cue && this.painted;
    this.cue=undefined;
    return view;
  }
  frame(now:number): CameraTransition | undefined {
    if (!this.cue) return;
    const {from,start,focus}=this.cue;
    const t=Math.max(0,(now-start)/(focus ? timing.move : timing.quick));
    if (t>=1 || calm()) { this.stop(); return; }
    return {from,amount:1-(1-t)**3,focus};
  }
}
