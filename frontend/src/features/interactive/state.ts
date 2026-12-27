import type { Definition, FigureKind, FigureSpec, Params, Tour, View } from './contract.ts';
import { lessonFor, validLesson } from './lesson.ts';
import { beginTour, clockFor } from './tour.ts';
import { connections, splitLevels } from './plots/layout.ts';
import { plotDefinition } from './plots/definition.ts';
import { validateScene } from './scene/validate.ts';

export interface FigureState {
  params: Params;
  view: View;
  tour: Tour;
  time: number;
  step: number;
}

export interface FigureVersion {
  version: number;
  spec: FigureSpec;
  state: Partial<FigureState>;
  source: 'initial' | 'save' | 'restore' | 'patch' | 'snapshot' | 'repair' | 'lesson';
}
export interface FigureRecord extends Omit<FigureVersion, 'source'> {
  id: string;
  nodeId: string;
  revision: number;
  anchors: { messageId: string; slot: number; version: number }[];
}
export const kinds: FigureKind[] = ['scene','chart','network','tree','flow'];
export function definition(spec: FigureSpec): Definition {
  if (spec.kind === 'scene') return {
    title: spec.title, controls: spec.controls, maxStep: Math.round(spec.duration * 30),
    rate: Math.round(spec.duration * 30) / spec.duration, caption: spec.guide, layer: 2, rotate: true,
  };
  return plotDefinition(spec);
}
export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
function bounded(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

function legacyFocus(spec: FigureSpec, step: number) {
  // 旧版只存了遍历序号。仅在初次读取时查表，播放从此只用路线。
  if (step < 1 || spec.kind === 'scene') return;
  if (spec.kind === 'chart') return step - 1;
  const indices = spec.nodes!.map((_, i)=>i);
  if (spec.kind === 'network') {
    const degree = indices.map(i=>connections('network',spec.edges!,i).outgoing.length);
    return indices.sort((a,b)=>degree[b]-degree[a] || a-b)[step-1];
  }
  return splitLevels(indices.length,spec.edges!).flat()[step-1] ?? step-1;
}

export function safeView(v?: View): View {
  return {
    x: bounded(v?.x, -10, 10, 0), y: bounded(v?.y, -10, 10, 0),
    zoom: bounded(v?.zoom, .25, 10, 1), yaw: bounded(v?.yaw, -10, 10, 0),
    pitch: bounded(v?.pitch, -Math.PI / 2, Math.PI / 2, 0),
    rate: bounded(v?.rate, .125, 8, 1), labels: Math.round(bounded(v?.labels, 0, 1, 1)),
    selected: Math.floor(bounded(v?.selected, -1, 1_000_000, -1)),
  };
}

export function startingState(spec: FigureSpec, saved?: Partial<FigureState>): FigureState {
  const def = definition(spec);
  const params: Params = {};
  for (const { key, min, max, initial } of def.controls) {
    params[key] = bounded(saved?.params?.[key], min, max, bounded(spec.params?.[key], min, max, initial));
  }
  const view = safeView(saved?.view);
  const plan = lessonFor(spec);
  const t = bounded(saved?.time, 0, def.maxStep / def.rate, bounded(saved?.step, 0, def.maxStep, 0) / def.rate);
  const old = !saved?.tour && saved?.step ? legacyFocus(spec,saved.step) : undefined;
  const tour = beginTour(plan,saved?.tour,view,t,old);
  if (tour.other) tour.other = safeView(tour.other);
  if (!plan.scene && spec.kind !== 'chart' && !spec.walk) view.selected = -1;
  if (spec.kind === 'chart' && !saved?.tour) view.selected = -1;
  return { params,view,...clockFor(plan,tour,def.rate,def.maxStep) };
}

export const currentStep = (time: number, def: Definition) => Math.min(def.maxStep, Math.floor(time * def.rate + 1e-8));

export function advance(state: FigureState, def: Definition, elapsed: number): FigureState {
  const time = clamp(state.time + elapsed * (state.view.rate ?? 1), 0, def.maxStep / def.rate);
  return { ...state, time, step: currentStep(time, def) };
}

export function seek(state: FigureState, def: Definition, target: number): FigureState {
  const step = clamp(Math.round(target), 0, def.maxStep);
  return { ...state, step, time: step / def.rate };
}

export function validKeys(input: unknown, allowed: string[]): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    && Object.keys(input).every(key => allowed.includes(key));
}
function label(v: unknown, limit = 48) {
  return typeof v === 'string' && v.trim().length > 0 && [...v].length <= limit
    && !/[\p{C}\p{Z}]/u.test(v.replace(/[ \u3000]/g, ''));
}
function stringList(list: unknown, min = 1): list is string[] {
  return Array.isArray(list) && list.length >= min && list.length <= 32 && list.every(v => label(v));
}
function validTree(edges: number[][], n: number) {
  const reached = new Set(Array.from({ length: n }, (_, i) => i));
  for (const [, to] of edges) reached.delete(to);
  if (reached.size !== 1 || edges.length !== n - 1) return false;
  for (let depth = 0; depth < n; depth++) for (const [from, to] of edges) if (reached.has(from)) reached.add(to);
  return reached.size === n;
}
export function visibleControls(spec: FigureSpec) {
  return definition(spec).controls;
}

export const numeric = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** 流式帧不等后端落库，同样只接收有界数据。没有动态 HTML 或脚本插值。 */
export function validateSpec(raw: unknown): FigureSpec | undefined {
  if (typeof raw === 'object' && raw && 'kind' in raw && raw.kind === 'scene') {
    const model = validateScene(raw);
    return model && validLesson(model) ? model : undefined;
  }
  if (!validKeys(raw, ['kind', 'title', 'goal', 'guide', 'params', 'values', 'labels', 'nodes', 'edges', 'lesson', 'walk'])) return;
  const spec = raw as unknown as FigureSpec;
  if (!kinds.includes(spec.kind)) return;
  if (spec.guide != null && !label(spec.guide,200)) return;
  if (spec.goal != null && !label(spec.goal,160)) return;
  if (spec.title !== undefined && !label(spec.title, 80)) return;
  const graph = ['network', 'flow', 'tree'].includes(spec.kind);
  const list = spec.kind === 'chart';
  if (graph) {
    if (!stringList(spec.nodes, 2) || !Array.isArray(spec.edges) || !spec.edges.length || spec.edges.length > 64) return;
    const n = spec.nodes.length;
    if (!spec.edges.every(edge => Array.isArray(edge) && edge.length === 2 && edge[0] !== edge[1]
      && edge.every(i => Number.isInteger(i) && i >= 0 && i < n))) return;
    if (spec.kind === 'tree' && !validTree(spec.edges, n)) return;
  } else if (spec.nodes !== undefined || spec.edges !== undefined) return;
  if (list) {
    const values = spec.values;
    if (!Array.isArray(values) || values.length < 1 || values.length > 32 || !values.every(v => numeric(v) && Math.abs(v) <= 1e6)) return;
    if (spec.labels !== undefined && (!stringList(spec.labels) || spec.labels.length !== values.length)) return;
  } else if (spec.values !== undefined || spec.labels !== undefined) return;
  if (spec.params !== undefined) {
    const controls = definition(spec).controls;
    if (!validKeys(spec.params, controls.map(c => c.key))) return;
    for (const c of controls) {
      const v = spec.params[c.key];
      if (v === undefined) continue;
      if (!numeric(v) || v < c.min || v > c.max) return;
    }
  }
  return validLesson(spec) ? spec : undefined;
}
