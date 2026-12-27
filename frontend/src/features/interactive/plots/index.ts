import type { CreateScene, Definition, FigureSpec, Frame, Scene } from '../contract.ts';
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
  return {
    draw(frame: Frame) {
      if (frame.width < 120 || frame.height < 132) return { text: '请扩大图示区域' };
      const params = resolve(def.controls, frame.params);
      const step = clamp(Math.floor(frame.step), 0, def.maxStep);
      ctx.save();
      try {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const result = scene.draw({ ...frame, step, params });
        return { ...result, renderer: 'Canvas 2D' };
      } finally {
        ctx.restore();
      }
    },
    pick: scene.pick,
    zoomAnchor: scene.zoomAnchor,
    dispose: scene.dispose,
  };
};
