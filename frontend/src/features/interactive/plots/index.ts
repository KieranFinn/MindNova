import type { CreateScene, Definition, FigureSpec, Frame, Scene, View } from '../contract.ts';
import { visiblePin } from '../cameraMotion.ts';
import { barScene } from './bars.ts';
import { plotDefinition } from './definition.ts';
import { graphScene } from './graphs.ts';
import { clamp, resolve, type Pen } from './paint.ts';

function instantiate(c: Pen, spec: FigureSpec, def: Definition): Scene {
  switch (spec.kind) {
    case 'chart': return barScene(c, spec);
    case 'network': case 'tree': case 'flow': return graphScene(c, spec, def);
    default: throw new Error('未知的二维图示');
  }
}

export const createPlot: CreateScene = ({ ctx }, spec) => {
  const def = plotDefinition(spec);
  const scene = instantiate(ctx, spec, def);
  let drawn: View | undefined;
  return {
    draw(frame: Frame) {
      drawn = undefined;
      if (frame.width < 120 || frame.height < 132) return { text: '请扩大图示区域' };
      const params = spec.logic ? frame.params : resolve(def.controls, frame.params);
      const step = clamp(Math.floor(frame.step), 0, def.maxStep);
      ctx.save();
      try {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const result = scene.draw({ ...frame, step, params });
        drawn = frame.view;
        return { ...result, renderer: 'Canvas 2D' };
      } finally {
        ctx.restore();
      }
    },
    caseChanged() { drawn=undefined; scene.caseChanged?.(); },
    pick: (x,y) => drawn ? scene.pick?.(x,y) ?? -1 : -1,
    zoomAnchor(view) {
      const pin=drawn && scene.zoomAnchor?.();
      if (!pin || !drawn || !view || view===drawn) return pin;
      if (view.selected!==drawn.selected) return;
      // 连按平移再缩放时，绘制位置与目标视角可能仍相差几帧。
      const ratio=view.zoom/drawn.zoom;
      const x=.5+view.x+(pin.x-.5-drawn.x)*ratio;
      const y=.5+view.y+(pin.y-.5-drawn.y)*ratio;
      return visiblePin({x,y});
    },
    dispose() { drawn=undefined; scene.dispose?.(); },
  };
};
