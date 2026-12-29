import type { Definition, FigureSpec, Params } from './contract.ts';
import type { Events } from './playerFrame.ts';
import type { FigureState } from './state.ts';
import { lessonFor, type Lesson } from './lesson.ts';
import { liveSpec, remember, trace } from './machine.ts';
import { controlRange } from './execution.ts';
import { clamp } from './scalar.ts';
import { clockFor, direction } from './tour.ts';

interface Source {
  spec: FigureSpec;
  def: Definition;
  state: FigureState;
  lesson: Lesson;
  worker: Events['worker'];
  prepareInput?: (params:Params)=>void;
}
type Report = (message?:string) => void;
type Edit = { key:string; value:number; report:Report };

function adjusted({state, def}: Source, key:string, value:number) {
  const field = def.controls.find(control => control.key === key);
  if (!field || !Number.isFinite(value)) return;
  const c = controlRange(field,state.series);
  const steps = Math.round((value - c.min) / c.step);
  const next = clamp(Number((c.min + steps * c.step).toPrecision(12)), c.min, c.max);
  if (next !== state.params[key]) return { ...state.params, [key]:next };
}

/** 内嵌与独立文件共用输入和执行路径。切换案例、重置和销毁时一并取消在途计算。 */
export class PlayerInput {
  private computing?: Worker;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Edit;
  private queued?: Edit;
  private read: () => Source | undefined;
  private change: (state:FigureState, lesson?:Lesson) => void;

  constructor(read:PlayerInput['read'], change:PlayerInput['change']) {
    this.read = read;
    this.change = change;
  }
  cancel() {
    clearTimeout(this.timer);
    this.computing?.terminate();
    this.computing = undefined;
    this.queued = this.pending = undefined;
  }
  finish = () => {
    const last = this.queued ?? this.pending;
    if (last) last.report(this.parameter(last.key, last.value));
  };
  /** 连续拖动只保留最后一次输入。工作线程只接收计算规则和参数。 */
  slide = (key:string, value:number, report:Report):void => {
    const current = this.read();
    if (!current || !Number.isFinite(value)) return;
    const { spec:{logic:model}, state, worker:create } = current;
    if (!model || !create || !(model.rules.some(r => r.repeat > 4) || state.tour.path.length > 20)) {
      report(this.parameter(key,value));
      return;
    }
    if (this.pending) { this.queued = {key,value,report}; return; }
    const params = adjusted(current,key,value);
    if (!params) { report(); return; }
    const series = state.series;
    this.pending = {key,value,report};
    clearTimeout(this.timer);
    try {
      const worker = this.computing ??= create();
      worker.onmessage = ({data}) => {
        if (this.computing !== worker || !this.pending) return;
        clearTimeout(this.timer);
        const more = this.queued;
        this.queued = this.pending = undefined;
        this.timer = setTimeout(() => this.cancel(), 3000);
        if (more) return this.slide(more.key, more.value, more.report);
        if (data.error) return report(data.error);
        remember(model,params,series,data.events);
        report(this.rerun(params,series));
      };
      worker.onerror = e => { e.preventDefault(); if (this.computing === worker) this.finish(); };
      this.timer = setTimeout(this.finish,1200);
      worker.postMessage({model,params,series});
    } catch { this.finish(); }
  };
  series = (values:number[]) => {
    this.cancel();
    const current = this.read();
    if (current) return this.rerun({...current.state.params},values);
  };
  parameter = (key:string, value:number) => {
    this.cancel();
    const current = this.read();
    if (!current) return;
    const params = adjusted(current,key,value);
    if (!params) return;
    if (current.spec.logic) return this.rerun(params,current.state.series);
    this.change({...current.state,params});
  };
  experiment = (params:Params) => {
    this.cancel();
    const source=this.read();
    if(!source) return '图解暂时不可操作。';
    return this.rerun(params,source.state.series);
  };
  private rerun(params:Params, series?:number[]) {
    const source = this.read();
    if (!source?.spec.logic) return;
    const {spec, state, def} = source;
    const {tour} = state;
    try {
      if (series && series !== state.series) {
        for (const field of def.controls) {
          if (field.range !== 'series') continue;
          const {min,max} = controlRange(field,series);
          params[field.key] = clamp(params[field.key],min,max);
        }
      }
      const fraction = direction(source.lesson,tour).fraction;
      const old = trace(source.spec.logic,state.params,state.series);
      const fresh = trace(source.spec.logic,params,series);
      let shared = 0;
      while (shared < old.length && old[shared].id === fresh[shared]?.id) shared++;
      const input = {...state,params,...(series ? {series} : {})};
      const lesson = lessonFor(liveSpec(spec,input));
      const index = Math.min(tour.index,shared,fresh.length-1);
      const elapsed = index === tour.index && index < shared ? lesson.chapters[index].seconds*fraction : 0;
      const next = {...tour,path:lesson.route!,compare:undefined,index,elapsed};
      const view = spec.kind === 'chart' && series && input.view.selected >= series.length
        ? {...input.view,selected:-1} : input.view;
      const updated = {...input,view,...clockFor(lesson,next,def.rate,def.maxStep)};
      source.prepareInput?.(params);
      this.change(updated,lesson);
    } catch (e) {
      return e instanceof Error ? e.message : '这组输入不能运行。';
    }
  }
}
