import type { Control, Definition, FigureSpec } from '../contract.ts';

function control(key: string, label: string, min: number, max: number, step: number, initial: number): Control {
  return { key, label, min, max, step, initial };
}
export function plotDefinition(spec: FigureSpec): Definition {
  if(spec.logic)return {
    layer:1,title:spec.title??'序列',caption:spec.guide??'',controls:spec.controls??[],maxStep:96,rate:1,
  };
  if (spec.kind === 'chart') return {
    layer: 1, title: '柱状图', caption: spec.guide ?? '点选柱子查看原值，纵轴缩放只改变显示比例。',
    maxStep: Math.max(1, spec.values?.length ?? 0), rate: 2,
    controls: [control('scale', '纵轴缩放', .5, 2, .05, 1)],
  };
  const network = spec.kind === 'network';
  return {
    layer: 1, title: network ? '知识关系网络' : spec.kind === 'tree' ? '层级图' : '流程图',
    caption: spec.guide ?? (network ? '点选一个概念，查看与它直接相连的节点。' : '沿箭头查看连接，点选节点查看上一步和下一步。'),
    maxStep: Math.max(1, spec.nodes?.length ?? 0), rate: 1.25,
    controls: [network ? control('distance', '节点距离', .5, 1.5, .05, 1)
      : control('spacing', '布局', .6, 1.4, .05, 1)],
  };
}
