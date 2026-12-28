import type { Body, FigureSpec, Model, Palette } from '../src/features/interactive/contract.ts';

/** 测试使用和应用相同的声明式图形。题材和公式只在测试输入中指定。 */
export const piece: Body = {
  id: 'point', name: '标记点', type: 'sphere', color: 'accent', count: 1, opacity: 1,
  pos: [0,0,0], size: [1,1,1], rot: [0,0,0], scale: [1,1,1], pivot: [0,0,0],
};
const distance = '4*pow(1-rate,floor(t))';
export const motion: Model = {
  kind: 'scene', title: '二次函数迭代', goal: '观察距离如何变化', guide: '调节步长，比较每秒的位置',
  camera: [0,0], duration: 12, controls: [{ key:'rate', label:'步长', min:.05, max:2, step:.01, initial:.2 }],
  objects: [{ ...piece, pos: [distance,0,0] }], vars: {}, cues: [],
  programs: { [distance]: [4,1,'$rate','-','$t','floor','pow','*'] },
  readings: [{ label:'位置', value:distance, unit:'' }],
};
export const path: FigureSpec = {
  kind: 'flow', title: '比较结果', nodes: ['取得测量值', '是否达到标准', '合格', '复查'],
  edges: [[0,1],[1,2],[1,3]],
};
export const example: FigureSpec = {
  ...path, walk: {
    given: '测量值为 8', aim: '判断是否合格', review: '门槛为 6，已核对两个分支', changes: [],
    steps: [
      { node:0, clue:'测量值为 8', why:'先记录观测值', result:'记录 8',
        reject:[{label:'跳过', reason:'缺少比较所需的输入'}] },
      { node:1, clue:'记录 8', why:'8 达到门槛 6', result:'通过检查',
        reject:[{to:3, reason:'只有低于 6 才需要复查'}] },
      { node:2, clue:'通过检查', why:'满足门槛', result:'合格',
        reject:[{label:'复查', reason:'当前记录无需重复测量'}] },
    ],
  },
};
export const palette: Palette = {
  accent:'#124770',bg:'#fbfcf8',ink:'#171f2c',muted:'#4d6270',secondary:'#ba7215',
  warm:'#cc9933',grid:'#7c859b',danger:'#d42120',dark:false,
};

/** node:test 不创建窗口，记录保存成功后发给学习追踪的通知。 */
export function studyEvents() {
  const bus = new EventTarget();
  Object.assign(globalThis, { window: bus });
  return bus;
}
