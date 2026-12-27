import type { CreateScene, Direction, FigureSpec, Frame, Palette, Readout, Scene, Tour, View } from './contract.ts';
import { clamp, definition, safeView, startingState, type FigureState } from './state.ts';
import { lessonFor, type Lesson } from './lesson.ts';
import { advanceTour, atTime, clockFor, direction, seekTour, visit } from './tour.ts';
import { gestures, zoom } from './gesture.ts';

export interface Playback {
  state: FigureState;
  info: Readout;
  playing: boolean;
  error?: string;
}
interface Events {
  cacheScope?: object;
  display: (current: Playback) => void;
  change: (state: FigureState) => void;
  presented?: (renderer: string, readyAt: number, paintAt: number) => void;
}

function colors(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const get = (name: string) => css.getPropertyValue('--' + name).trim();
  return {
    bg: get('side'), ink: get('ink'), muted: get('muted'), grid: get('line'),
    accent: get('accent'), secondary: get('figure-second'), warm: get('figure-warm'),
    danger: get('danger'), dark: css.colorScheme === 'dark',
  };
}

/** 同一套时钟、手势、状态用于对话和离线文件。绘制不依赖 React 的调度频率。 */
export class Player {
  private spec: FigureSpec;
  private def: ReturnType<typeof definition>;
  readonly lesson: Lesson;
  private events: Events;
  private canvas: HTMLCanvasElement;
  private gpu: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scene: Scene;
  private palette: Palette;
  private state: FigureState;
  private committed: FigureState;
  private readout: Readout = { text: '' };
  private playing = false;
  private visible = true;
  private previous = 0;
  private shown = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private next = 0;
  private check = 0;
  private first = true;
  private failed = false;
  private disposed = false;
  private observer: ResizeObserver;
  private theme: MutationObserver;
  private detach?: () => void;

  constructor(spec: FigureSpec, initial: FigureState, canvas: HTMLCanvasElement, gpu: HTMLCanvasElement,
    create: CreateScene, events: Events, interactive = true, visible = true) {
    this.visible = visible;
    this.def = definition(spec);
    this.lesson = lessonFor(spec);
    this.events = events;
    this.spec = spec;
    this.canvas = canvas;
    this.gpu = gpu;
    this.state = this.committed = initial;
    this.palette = colors(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('这台设备的绘图环境暂不可用。');
    this.ctx = ctx;
    this.measure();
    this.scene = create({ gpu, ctx, invalidate: this.invalidate, displayed: () => this.visible, cacheScope: events.cacheScope }, spec);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(canvas);
    this.theme = new MutationObserver(() => { this.palette = colors(canvas); this.request(); });
    const page = canvas.ownerDocument;
    this.theme.observe(page.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-shifting'] });
    page.addEventListener('visibilitychange', this.refresh);
    window.addEventListener('pagehide', this.pause);
    window.addEventListener('resize', this.resize);
    this.interactive(interactive);
    if (!page.hidden) this.draw(performance.now());
  }

  /** 追问期间暂时锁定目标图，不重建 WebGL 上下文或工作线程。 */
  interactive(enabled: boolean) {
    if (this.disposed || enabled === !!this.detach) return;
    if (!enabled) {
      this.pause();
      this.detach?.();
      this.detach = undefined;
      return;
    }
    this.detach = gestures(this.canvas, !!this.def.rotate, {
      view: () => this.takeCamera(),
      zoomBy: this.zoomBy,
      move: view => this.move(view, false),
      pick: (x, y) => {
        const selected = this.scene.pick?.(x, y) ?? -1;
        if (selected >= 0 || this.state.view.selected >= 0) this.inspect(selected);
      },
      finish: this.commit,
    });
  }

  private measure() {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return false;
    const maxPixels = this.spec.kind === 'scene' ? 3_500_000 : 5_000_000;
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(maxPixels / (width * height)));
    if (width === this.width && height === this.height && this.dpr === dpr) return false;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    for (const canvas of this.def.rotate ? [this.canvas, this.gpu] : [this.canvas]) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    }
    return true;
  }
  private resize = () => { if (!this.disposed && this.measure()) this.request(); };

  private publish(error?: string) {
    this.events.display({ state: this.state, playing: this.playing, info: this.readout, error });
  }
  private invalidate = () => this.request();
  private request = () => {
    if (!this.disposed && !this.next && !this.failed && (this.visible || this.first) && !this.canvas.ownerDocument.hidden)
      this.next = requestAnimationFrame(this.draw);
  };
  private draw = (now: number) => {
    this.next = 0;
    if (!this.width || !this.height || this.disposed || this.failed || (!this.visible && !this.first)) return;
    const { width, height, dpr, palette, ctx, playing } = this;
    const previousChapter = this.state.tour.index;
    if (playing && this.previous) {
      const delta = clamp((now - this.previous) / 1000, 0, .1) * (this.state.view.rate ?? 1);
      this.state = this.locate(advanceTour(this.lesson,this.state.tour,delta));
    }
    this.previous = playing ? now : 0;
    const step = this.direction();
    const frame: Frame = { width,height,dpr,palette,playing,...this.state,direction:step };
    // 对照只换本帧焦点，保持原参数、物理时刻和手动镜头。关闭后原地返回。
    const comparison = step.tour.compare;
    if (comparison!==undefined && !this.lesson.graph) {
      const focus = step.chapter.comparisons?.[comparison];
      if (focus?.length) {
        frame.direction = {...step,tour:{...step.tour,manual:false},chapter:{...step.chapter,focus}};
        frame.view = {...frame.view,selected:-1};
      }
    }
    ctx.save();
    try {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width + 1, height + 1);
      this.readout = this.scene.draw(frame);
    } catch (e) {
      this.failed = true;
      this.playing = false;
      this.publish(e instanceof Error ? e.message : '暂时无法绘制这张图。');
      return;
    } finally { ctx.restore(); }
    if (this.first && !this.readout.pending) {
      this.first = false;
      this.canvas.dataset.painted = 'true';
      const ready = performance.now();
      const renderer = this.readout.renderer ?? 'Canvas 2D';
      // 下次刷新时再采样一轮。这个上界包含浏览器合成时间，和提交到绘图队列的时刻分开。
      this.check = requestAnimationFrame(() => {
        this.check = requestAnimationFrame(() => this.events.presented?.(renderer, ready, performance.now()));
      });
    }
    if (playing && (step.ended || (step.waiting && step.fraction >= 1) || this.readout.done)) {
      this.playing = false;
      this.commit();
    }
    if (!this.playing || previousChapter !== this.state.tour.index || now - this.shown > 70) {
      this.shown = now;
      this.publish();
    }
    if (this.playing) this.request();
  };
  private refresh = () => {
    this.previous = 0;
    if (this.canvas.ownerDocument.hidden || !this.visible) {
      cancelAnimationFrame(this.next);
      this.next = 0;
      this.commit();
    } else { this.resize(); this.request(); }
  };
  show(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refresh();
  }
  private commit = () => {
    if (this.committed === this.state) return;
    this.committed = this.state;
    this.events.change(this.state);
  };
  current() { return this.state; }
  sync(state: FigureState) {
    if (state === this.committed || state === this.state) return;
    this.playing = false;
    this.state = this.committed = state;
    this.publish();
    this.request();
  }
  pause = () => {
    if (!this.playing && this.committed === this.state) return;
    this.playing = false;
    this.previous = 0;
    this.commit();
    if (!this.disposed && !this.failed) this.publish();
  };
  direction(): Direction { return direction(this.lesson,this.state.tour); }
  private locate(tour: Tour, view = this.state.view): FigureState {
    return { params:this.state.params,view,...clockFor(this.lesson,tour,this.def.rate,this.def.maxStep) };
  }
  private change(state: FigureState) {
    this.state = state;
    this.commit();
    this.publish();
    this.request();
  }
  private land(tour: Tour, play = false) {
    this.previous = 0;
    this.playing = play;
    const view = this.state.view;
    this.change(this.locate(tour, this.lesson.scene || view.selected < 0 ? view : {...view,selected:-1}));
  }
  toggle = () => {
    if (this.failed || this.disposed || !this.detach) return;
    if (this.playing) { this.pause(); return; }
    const d = this.direction();
    if (d.waiting && d.fraction >= 1) return;
    if (d.ended || this.readout.done) { this.restart(); return; }
    if (d.tour.compare!==undefined) this.state = { ...this.state,tour:{...d.tour,compare:undefined} };
    if ((this.spec.kind === 'chart' || (this.lesson.graph && this.lesson.route)) && this.state.view.selected >= 0) {
      this.state = {...this.state,view:{...this.state.view,selected:-1}};
    }
    this.playing = true;
    this.previous = 0;
    this.publish();
    this.request();
  };
  /** 讲解按幕前进，三维全图仍可逐帧检查运动。 */
  step = (n = 1) => {
    if (!this.detach || !Number.isInteger(n)) return;
    const d = this.direction();
    if (d.raw) { this.jump(this.state.step+n); return; }
    this.chapter(d.tour.index+n);
  };
  chapter = (i: number) => {
    const t = this.state.tour;
    if (!this.detach || !Number.isSafeInteger(i) || i < 0 || i >= t.path.length) return;
    this.land(seekTour(this.lesson,t,i));
  };
  jump = (position: number) => {
    if (!this.detach || !Number.isFinite(position)) return;
    const d = this.direction();
    this.land(d.raw ? atTime(this.lesson,d.tour,clamp(position,0,this.def.maxStep)/this.def.rate)
      : seekTour(this.lesson,d.tour,position/1000));
  };
  go = (target: number) => {
    if (!this.detach || !Number.isSafeInteger(target)) return;
    const d = this.direction();
    if (this.lesson.route && this.lesson.graph) {
      const reject = d.chapter.decision?.reject.findIndex(a=>a.to===target) ?? -1;
      if (d.tour.mode==='guide' && reject>=0) { this.compare(reject); return; }
      if (d.tour.mode==='all' && !this.lesson.route.includes(target)) {
        if (!this.lesson.chapters[target]) return;
        this.pause();
        const v = this.state.view;
        this.move({...v,selected:v.selected===target ? -1 : target},true);
        return;
      }
    }
    const tour = visit(this.lesson,d.tour,target);
    if (tour === d.tour) return;
    const onward = tour.index > d.tour.index && d.options.some(o=>o.to === target);
    this.land(tour, onward && (this.playing || (d.waiting && d.fraction >= 1)));
  };
  compare = (index:number) => {
    if (!this.detach || !Number.isSafeInteger(index)) return;
    const d = this.direction();
    if (d.tour.mode!=='guide' || !d.chapter.decision?.reject[index]) return;
    this.pause();
    const compare = d.tour.compare===index ? undefined : index;
    this.change({...this.state,tour:{...d.tour,compare}});
  };
  restoreExample = () => {
    const baseline = this.spec.walk?.baseline;
    if (!this.detach || !baseline) return;
    this.pause();
    this.change({...this.state,params:{...baseline}});
  };
  mode = (mode: Tour['mode']) => {
    const { tour,view } = this.state;
    if (!this.detach || tour.mode === mode) return;
    // 每个模式保留自己的镜头，但共享进度、分支、倍速和参数。
    const other = tour.other ?? safeView();
    const next = { ...other, rate:view.rate,labels:view.labels,selected:this.lesson.scene ? other.selected : -1 };
    this.change(this.locate({ ...tour,mode,compare:undefined,other:view },next));
  };
  follow = () => {
    if (!this.detach) return;
    const {tour,view} = this.state;
    this.change(this.locate({ ...tour,compare:undefined,manual:false },{ ...safeView(),rate:view.rate,labels:view.labels }));
  };
  private takeCamera(): View {
    if (this.state.tour.compare!==undefined) {
      this.state = {...this.state,tour:{...this.state.tour,compare:undefined}};
    }
    const {tour,view} = this.state;
    if (!this.lesson.scene || tour.mode === 'all' || tour.manual) return view;
    const applied = this.scene.appliedView?.() ?? view;
    this.state = { ...this.state,view:applied,tour:{...tour,manual:true} };
    return applied;
  }
  reset = () => {
    this.playing = false;
    this.previous = 0;
    const params = this.spec.walk?.baseline;
    this.change(startingState(this.spec, params ? {params} : undefined));
  };
  private move(view: View, commit: boolean) {
    this.state = { ...this.state, view };
    if (commit) this.commit();
    this.request();
  }
  private zoomBy = (factor: number) => {
    const point = this.scene.zoomAnchor?.();
    return zoom(this.takeCamera(), factor, point?.x, point?.y);
  };
  zoom = (factor: number) => {
    if (Number.isFinite(factor) && factor > 0) this.move(this.zoomBy(factor), true);
  };
  home = () => {
    if (this.state.tour.mode === 'guide') { this.follow(); return; }
    this.move({ ...safeView(), rate:this.state.view.rate, labels:this.state.view.labels }, true);
  };
  inspect = (index:number) => {
    if (!this.detach || !Number.isSafeInteger(index)) return;
    if (this.lesson.graph) {
      if (index >= 0) this.go(index);
      return;
    }
    this.pause();
    if (this.spec.kind === 'chart') {
      const target = this.lesson.chapters.find(c=>c.focus[0] === index)
        ?? this.lesson.chapters.find(c=>c.focus.includes(index));
      const tour = target ? visit(this.lesson,this.state.tour,target.id) : this.state.tour;
      this.change(this.locate(tour,{...this.state.view,selected:index}));
      return;
    }
    if (index === -1 && this.state.tour.mode === 'guide') { this.follow(); return; }
    const view = this.takeCamera();
    this.move({...view,selected:view.selected === index ? -1 : index},true);
  };
  restart = () => {
    if (this.failed || this.disposed || !this.detach) return;
    this.land(seekTour(this.lesson,this.state.tour,0),true);
  };
  forward = () => {
    if (!this.detach) return;
    const d = this.direction();
    const tour = d.raw
      ? atTime(this.lesson,d.tour,this.state.time + this.def.maxStep/this.def.rate/10)
      : seekTour(this.lesson,d.tour,d.tour.index+d.fraction+d.tour.path.length/10);
    this.land(tour,this.playing);
  };
  rate = (rate: number) => {
    if (!this.detach || !Number.isFinite(rate)) return;
    this.change({...this.state,view:{...this.state.view,rate:clamp(rate,.125,8)}});
  };
  labels = () => {
    this.move({...this.state.view,labels:this.state.view.labels === 0 ? 1 : 0},true);
  };
  center = () => {
    const target = this.scene.zoomAnchor?.();
    if (!target || this.state.view.selected < 0) { this.home(); return; }
    const v=this.state.view;
    this.move({...v,x:clamp(v.x+.5-target.x,-10,10),y:clamp(v.y+.5-target.y,-10,10)},true);
  };
  parameter = (key: string, value: number) => {
    const c = this.def.controls.find(control => control.key === key);
    if (!c || !Number.isFinite(value)) return;
    const steps=Math.round((value-c.min)/c.step);
    const next=clamp(Number((c.min+steps*c.step).toPrecision(12)),c.min,c.max);
    if (next === this.state.params[key]) return;
    const state = { ...this.state, params: { ...this.state.params, [key]: next } };
    this.change(state);
  };
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.pause();
    this.observer.disconnect();
    this.theme.disconnect();
    this.canvas.ownerDocument.removeEventListener('visibilitychange', this.refresh);
    window.removeEventListener('pagehide', this.pause);
    window.removeEventListener('resize', this.resize);
    this.detach?.();
    cancelAnimationFrame(this.next);
    cancelAnimationFrame(this.check);
    this.scene.dispose?.();
    delete this.canvas.dataset.painted;
    this.canvas.width = this.canvas.height = 1;
    this.gpu.width = this.gpu.height = 1;
  };
}
