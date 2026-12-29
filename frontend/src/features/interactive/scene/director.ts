import { calm } from '../../../shared/motion.ts';
import { between, sceneOriginY, short } from '../cameraMotion.ts';
import { smoothStep } from '../scalar.ts';
import type { Frame, View } from '../contract.ts';
import type { Assembly, Instance } from './model.ts';
import { bounds, camera, clamp, compose, radians } from './space.ts';

type Shot = { view: View; time: number; width: number; height: number; chapter: number };

/** 镜头目标由这一个时刻真实模型的投影求出。只改变相机，不修改时间、位置方程或网格。 */
export class Director {
  private last?: Shot;
  from = -1;
  mix = 1;
  framing?: {offset:number; halfWidth:number};
  private view?: View;
  applied = () => this.view;

  frame(frame: Frame, model: Assembly, parts: Instance[], mask: boolean[], shot?:number) {
    const { direction:d, width:w, height:h, view, time } = frame;
    this.framing=undefined;
    if (!d || d.tour.mode !== 'guide' || d.tour.manual) {
      this.last = undefined;
      this.from = -1;
      this.mix = 1;
      this.view = between(view,frame.transition);
      return this.view;
    }
    const preset = model.source.camera;
    const angle = d.chapter.camera ?? preset;
    // 同一模拟时刻也可能切到另一组部件。对照镜头不能复用刚才暂停的相机。
    const id = shot ?? d.chapter.id;
    const target: View = {
      ...view,x:0,y:0,selected:-1,zoom:1,
      yaw: short((angle[0]-preset[0])*radians),pitch: short((angle[1]-preset[1])*radians),
    };
    const prev = this.last;
    const pacing = d.chapter.reading ? d.chapter.reading / d.chapter.seconds : 1;
    const dt = prev ? (time-prev.time)*pacing : 0;
    const adjacent = prev && (id === prev.chapter || (d.previous?.decision?.group??d.previous?.id) === prev.chapter);
    const smooth = !frame.transition && !calm() && frame.playing && prev && adjacent && dt>0 && dt<.45
      && w===prev.width && h===prev.height;
    const velocity = smooth ? 1-Math.exp(-dt/.21) : 1;
    if (prev && smooth) {
      target.yaw = short(prev.view.yaw+short(target.yaw-prev.view.yaw)*velocity);
      target.pitch = short(prev.view.pitch+short(target.pitch-prev.view.pitch)*velocity);
    }
    if (d.chapter.focus.length) {
      const cam = camera({...frame,view:target},preset,model.fit,model.reference);
      let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
      for (const item of parts) {
        if (!mask[item.body] || item.opacity <= .002) continue;
        const {center,half} = bounds(compose(cam.matrix,item.matrix),item.mesh.box);
        for (const z of [center[2]-half[2],center[2]+half[2]]) {
          const a=cam.project([center[0]-half[0],center[1]+half[1],z]);
          const b=cam.project([center[0]+half[0],center[1]-half[1],z]);
          left=Math.min(left,a.x);right=Math.max(right,b.x);
          top=Math.min(top,a.y);bottom=Math.max(bottom,b.y);
        }
      }
      if (Number.isFinite(left+right+top+bottom)) {
        // 同一份取景范围也用于摆放标注，避免把局部的指引线延伸到整机外侧。
        this.framing={offset:(left+right-w)/2,halfWidth:(right-left)/2};
        const usable = view.labels===0 ? .81 : .63;
        const fit = Math.min(w*usable/Math.max(1,right-left),h*.72/Math.max(1,bottom-top));
        target.zoom = clamp(Math.min(d.chapter.zoom ?? 2.85,fit),.65,3.5);
        target.x = clamp(-this.framing.offset*target.zoom/w,-10,10);
        target.y = clamp((sceneOriginY-(top+bottom)/(2*h))*target.zoom,-10,10);
      }
    } else target.zoom = d.chapter.zoom ?? 1;
    if (smooth && prev) {
      // 缩放稍慢，平移较快，抑制旋转零件的包围盒变化引起的呼吸感。
      const pan = 1-Math.exp(-dt/.135);
      const z = 1-Math.exp(-dt/.275);
      target.x = prev.view.x + (target.x-prev.view.x)*pan;
      target.y = prev.view.y + (target.y-prev.view.y)*pan;
      target.zoom = prev.view.zoom + (target.zoom-prev.view.zoom)*z;
    } else if (!frame.transition && prev && id===prev.chapter && dt===0 && w===prev.width && h===prev.height
      && prev.view.labels === target.labels && frame.params === this.params) {
      // 暂停时不因为额外重绘跳到插值终点。
      this.view = {...prev.view,rate:view.rate};
      return this.view;
    }
    if (smooth && prev) {
      if (prev.chapter !== id) this.from=prev.chapter;
      this.mix = smoothStep(d.tour.elapsed*pacing/Math.min(.55,(d.chapter.reading ?? d.chapter.seconds)*.5));
      if (this.mix >= 1) this.from=-1;
    } else {
      this.mix=1;
      this.from=-1;
    }
    this.params = frame.params;
    this.last = {view:target,width:w,height:h,time,chapter:id};
    this.view = between(target,frame.transition);
    return this.view;
  }
  private params?: Frame['params'];
}
