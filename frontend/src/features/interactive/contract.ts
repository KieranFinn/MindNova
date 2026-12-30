/** 内嵌和单文件导出共用。渲染器只接收两块画布、有限配置和当帧状态，不依赖 React 或应用接口。 */
export type FigureKind = 'scene' | 'network' | 'flow' | 'tree' | 'chart';
export type Params = Record<string, number>;
export type Scalar = number | string;
export type Triple = [Scalar, Scalar, Scalar];
export type Form = 'sphere' | 'box' | 'cone' | 'cylinder' | 'torus' | 'tube' | 'arrow' | 'surface' | 'group';
/** 实物颜色明确给出十六进制，其他部件由当前主题着色。 */
export type SceneColor = 'auto' | 'accent' | 'secondary' | 'warm' | 'muted' | 'ink' | `#${string}`;
export interface Body {
  id: string; type: Form; parent?: string; name?: string; info?: string;
  color: SceneColor; material?: 'metal' | 'matte' | 'glass' | 'glow'; opacity: Scalar;
  pos: Triple; size: Triple; rot: Triple; pivot: Triple; scale: Triple; count: Scalar;
  path?: Triple[]; curve?: Triple; radius?: Scalar; thickness?: number; closed?: boolean; smooth?: boolean;
  flow?: Scalar; dots?: number; flowColor?: SceneColor; surface?: Triple;
  marker?: 'sphere' | 'box' | 'cylinder' | 'cone'; markerSize?: Triple;
}
/** 讲解只有文本、引用、时点和镜头参数。图的目标是节点号，场景与图表的目标是幕号。 */
export type LessonChoice = { to: number; label: string };
export interface LessonBeat {
  title?: string;
  text: string;
  focus: (string | number)[];
  at?: number;
  seconds?: number;
  camera?: [number,number];
  zoom?: number;
  example?: [string,string];
  choices?: LessonChoice[];
  next?: number;
}
/** 案例的输入只存一份，下一步的输入由上一步 result 唯一确定。 */
export interface Alternative {
  to?: number;
  label?: string;
  reason: string;
  focus?: (number | string)[];
}
export interface WalkStep {
  ruleId?:string; group?:number;
  node?: number;
  decision?: number;
  choice?: string;
  title?: string;
  focus?: (number | string)[];
  at?: number;
  camera?: [number, number];
  zoom?: number;
  clue: string;
  why: string;
  result: string;
  /** 本地展开模板时计算的完整新值区间，不存入 MEL。 */
  resultMarks?: [number,number][];
  reject: Alternative[];
}
export interface CaseWalk {
  given: string;
  aim: string;
  review: string;
  changes: string[];
  baseline?: Params;
  decisions?: {title:string; options:string[]; at?:number}[];
  steps: WalkStep[];
  /** 精简讲解。每步只有理由和结果，skipped 是没写好而略去的步数。 */
  brief?: boolean;
  skipped?: number;
}
export interface Rule {
  presentation?:"motion"|"step";
  id: string; node?:number; when: Scalar; set: Record<string,Scalar>; stop: boolean; repeat: number;
  write?: [Scalar, Scalar]; swap?: [Scalar, Scalar];
}
export type Relation = 'lt'|'eq'|'gt';
export interface Probe {
  id:string; rule:string; left:string; right:string; inputs:Params; unit?:string; drag?:string; timed?:boolean;
}
interface Prediction { prompt:string; labels:[string,string]; reasons:Record<Relation,string>; reflect?:Partial<Record<Relation,string>> }
export interface Logic {
  trace?: string;
  probes?: Probe[];
  state: Record<string,Scalar>; derive: Record<string,Scalar>; rules: Rule[];
  code: Record<string,Scalar[]>; limit: number; series?: number[]; ordered?: boolean;
  markers: Record<string,string>;
}
interface Narration {
  predictions?:Record<string,Prediction>;
  given: string; aim: string; brief?: boolean; skipped?: number;
  rules: Record<string,{title:string; clue:string; why:string; result:string; otherwise:string; focus?:string[]}>;
}
interface Common { controls?: Control[]; logic?: Logic; narration?: Narration; title?: string; params?: Params; goal?: string; guide?: string; lesson?: LessonBeat[]; walk?: CaseWalk }
export interface Model extends Common {
  kind: 'scene'; title: string; goal: string; guide: string; duration: number; camera: [number, number];
  objects: Body[]; controls: Control[]; vars: Record<string, Scalar>; programs: Record<string, Scalar[]>;
  readings: {label: string; value: Scalar; unit: string}[];
  cues: {at: number; text: string}[];
  nodes?: never; edges?: never; values?: never; labels?: never;
}
export interface Plot extends Common {
  kind: Exclude<FigureKind, 'scene'>;
  nodes?: string[]; edges?: number[][]; values?: number[]; labels?: string[];
}
export type FigureSpec = Model | Plot;
export interface Control {
  range?: "series";
  options?:string[];
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  initial: number;
  unit?: string;
  /** 提示变量含义或物理单位。 */
  hint?: string;
}
export interface Definition {
  title: string;
  controls: Control[];
  /** 最大离散步号及每秒默认推进步数。time 的单位是模拟时钟上的秒。 */
  maxStep: number;
  rate: number;
  caption: string;
  /** 已提供的静态图形也可逐步揭示。 */
  layer: 1 | 2 | 3;
  rotate?: boolean;
}
export interface View {
  /** 相对画布宽高的平移量。默认 x、y、yaw、pitch 都是 0，zoom 是 1。角度使用弧度。 */
  x: number;
  y: number;
  zoom: number;
  yaw: number;
  pitch: number;
  /** 单击选中部件或节点，-1 表示未选择。 */
  selected: number;
  rate?: number;
  labels?: number;
}
export interface Palette {
  bg: string;
  ink: string;
  muted: string;
  grid: string;
  accent: string;
  secondary: string;
  warm: string;
  danger: string;
  dark: boolean;
}
export interface Tour {
  mode: 'guide' | 'all';
  /** 当前选择的路线，含已走过的部分和能确定的后续段落。 */
  path: number[];
  index: number;
  elapsed: number;
  manual: boolean;
  /** 临时查看一个未选项，不改变本例的主线和进度。 */
  compare?: number;
  scripted: boolean;
  other?: View;
}
export interface Chapter {
  id: number;
  decision?: WalkStep;
  comparisons?: number[][];
  /** 讲解阅读时间可长于对应的物理区间，帧仍按模型真实时间计算。 */
  reading?: number;
  title: string;
  text: string;
  example?: [string,string];
  focus: number[];
  at: number;
  seconds: number;
  choices: LessonChoice[];
  next?: number;
  camera?: [number,number];
  zoom?: number;
  scripted: boolean;
}
export interface Direction {
  tour: Tour;
  chapter: Chapter;
  previous?: Chapter;
  next?: Chapter;
  fraction: number;
  waiting: boolean;
  ended: boolean;
  options: LessonChoice[];
  raw: boolean;
}
export type CameraTransition = { from:View; amount:number; focus:boolean };
export interface Frame {
  /** 仅用于绘制的镜头过渡，不参与保存、案例进度和方程计算。 */
  transition?: CameraTransition;
  /** 练习案例在相同坐标系里沿不同路径演示，上一案例仅留很淡的参照。 */
  reuse?: boolean;
  previousRoute?: number[];
  width: number;
  height: number;
  dpr: number;
  direction?: Direction;
  palette: Palette;
  time: number;
  step: number;
  playing: boolean;
  params: Params;
  view: View;
}
export interface Surface {
  /** 异步的有限计算完成后请求一次重绘。 */
  invalidate?(): void;
  /** 离屏预绘期间只提交轻量首帧，延后高开销的 GPU 初始化。 */
  displayed?(): boolean;
  /** 空对象仅用作缓存作用域。独立文件无须复用跨图数据。 */
  cacheScope?: object;
  /** 3D 专用，已按设备像素设置尺寸，绘制区与 ctx 一致。 */
  gpu: HTMLCanvasElement;
  /** 前景画布已清空，变换已设为 dpr 倍，单位为 CSS 像素。 */
  ctx: CanvasRenderingContext2D;
}
export interface Readout {
  /** 简短、随参数变化的当前数值。 */
  text: string;
  detail?: string;
  done?: boolean;
  /** 供性能测量记录。 */
  renderer?: string;
  pending?: boolean;
}
export interface Scene {
  prepareInput?(params: Params): void;
  caseChanged?(): void;
  draw(frame: Frame): Readout;
  /** 第一次手动接管时，从当前自动取景开始，保持画面连续。 */
  appliedView?(): View | undefined;
  /** 输入均是画布内的 CSS 像素坐标。 */
  pick?(x: number, y: number): number;
  /** 按画布比例返回目标镜头中的锚点。只有显式定位部件才允许取画面外的位置。 */
  zoomAnchor?(view?: View, outside?: boolean): { x: number; y: number } | undefined;
  dispose?(): void;
}
export type CreateScene = (surface: Surface, spec: FigureSpec) => Scene;
