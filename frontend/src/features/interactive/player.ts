import type { CreateScene, Direction, FigureSpec, Readout, Tour, View } from './contract.ts';
import { definition, safeView, startingState, type FigureState } from './state.ts';
import { clamp } from './scalar.ts';
import { liveSpec } from './machine.ts';
import { PlayerInput } from './playerInput.ts';
import { lessonFor, type Lesson } from './lesson.ts';
import { advanceTour, awaitingChoice, clockFor, direction, offsetStage, pickChapter, pickValue, progress, readStage, seekProgress, seekTour } from './tour.ts';
import { between, CameraMotion, samePose } from './cameraMotion.ts';
import { gestures, nextObject, pan, zoom } from './gesture.ts';
import { observeSurface, prepareCanvas, sceneFrame, type Events } from './playerFrame.ts';
export type { Playback } from './playerFrame.ts';

/** 同一套时钟、手势、状态用于对话和离线文件。绘制不依赖 React 的调度频率。 */
export class Player {
  private spec: FigureSpec;
  private def: ReturnType<typeof definition>;
  lesson: Lesson;
  private reuse: boolean;
  private previousRoute?: number[];
  private events: Events;
  private canvas: HTMLCanvasElement;
  private painter: ReturnType<typeof prepareCanvas>;
  private get scene() { return this.painter.scene; }
  private camera = new CameraMotion();
  private wheel = false;
  private state: FigureState;
  private committed: FigureState;
  private predicting = false;
  // 预测预设、准备动作和中间帧不能被记为独立调参。只有完成验证才单独提交个人事实。
  prediction(active:boolean) { this.predicting=active; }
  private readout: Readout = { text: '' };
  private playing = false;
  private visible = true;
  private previous = 0;
  private shown = 0;
  private next = 0;
  private first = true;
  private failed = false;
  private disposed = false;
  private surface: ReturnType<typeof observeSurface>;
  private detach?: () => void;
  position?: (value:number) => void;

  constructor(spec: FigureSpec, initial: FigureState, canvas: HTMLCanvasElement, gpu: HTMLCanvasElement,
    create: CreateScene, events: Events, interactive = true, visible = true) {
    this.visible = visible;
    this.reuse = !!events.reuse;
    this.def = definition(spec);
    this.lesson = lessonFor(liveSpec(spec,initial));
    this.events = events;
    this.spec = spec;
    this.canvas = canvas;
    this.state = this.committed = initial;
    this.painter = prepareCanvas(canvas, {gpu, invalidate:this.request, displayed:() => this.visible,
      cacheScope:events.cacheScope},create,spec);
    this.surface = observeSurface(canvas,gpu,!!this.def.rotate,this.refresh,this.request,this.pause,events.presented);
    this.interactive(interactive);
    if (!canvas.ownerDocument.hidden) this.draw(performance.now());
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
      player:this, view: () => this.takeCamera(true),
      move: (view,wheel) => this.move(view,false,wheel),
      pick: (x, y) => {
        const selected = this.scene.pick?.(x, y) ?? -1;
        if (selected >= 0 || this.state.view.selected >= 0) this.inspect(selected);
      },
      finish: this.commit,
    });
  }

  private publish(error?: string) {
    this.events.display({ state: this.state, playing: this.playing, info: this.readout, error }, this.spec);
  }
  private request = () => {
    if (!this.disposed && !this.next && !this.failed && (this.visible || this.first) && !this.canvas.ownerDocument.hidden)
      this.next = requestAnimationFrame(this.draw);
  };
  private draw = (now: number) => {
    this.next = 0;
    if (this.disposed || this.failed || (!this.visible && !this.first)) return;
    const {width,height,dpr}=this.surface.measure(), {playing}=this;
    if (!width || !height) { this.suspend(); return; }
    if (this.wheel) this.commit();
    const palette = this.surface.colors();
    const previousChapter = this.state.tour.index;
    if (playing && this.previous) {
      const delta = clamp((now - this.previous) / 1000, 0, .1) * (this.state.view.rate ?? 1);
      this.state = this.locate(advanceTour(this.lesson,this.state.tour,delta));
    }
    this.previous = playing ? now : 0;
    const step = this.direction();
    const frame = sceneFrame(width,height,dpr,palette,playing,this.state,step,this.lesson.graph,this.reuse,this.previousRoute);
    frame.transition = this.camera.frame(now);
    if (!this.lesson.scene) frame.view=between(frame.view,frame.transition);
    try {
      this.readout = this.painter.draw(frame);
      this.camera.painted=this.scene.appliedView?.() ?? frame.view;
    } catch (e) {
      this.failed = true;
      this.setPlaying(false);
      this.publish(e instanceof Error ? e.message : '暂时无法绘制这张图。');
      return;
    }
    if (this.first && !this.readout.pending) {
      this.first = false;
      this.surface.submitted(this.readout);
    }
    if (playing && (step.ended || awaitingChoice(step) || this.readout.done)) {
      this.setPlaying(false);
      this.commit();
    }
    // 进度游标跟随画面，其余标题、说明和读数保留低频更新。
    if (playing) this.position?.(progress(step,this.state.step));
    if (!this.playing && !frame.transition || previousChapter !== this.state.tour.index || now - this.shown > 70) {
      this.shown = now;
      this.publish();
    }
    if (this.playing || frame.transition) this.request();
  };
  private setPlaying(play:boolean) { this.playing=play; this.previous=0; }
  /** 页面、视区或画布暂不可见，保留播放意图，恢复首帧不补算隐藏时长。 */
  private suspend() {
    this.previous = 0;
    this.camera.stop();
    cancelAnimationFrame(this.next);
    this.next = 0;
    this.commit();
  }
  private refresh = () => {
    if (this.canvas.ownerDocument.hidden || !this.visible) this.suspend();
    else this.surface.resize();
  };
  show(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refresh();
  }
  private commit = () => {
    this.wheel=false;
    if (this.predicting || this.committed === this.state) return;
    this.committed = this.state;
    this.events.change(this.state);
  };
  current() { return this.state; }
  completed() { return !this.failed && this.direction().ended; }
  /** 只允许在同一个框架实例内换讲解。旧案例在选择时已暂停并保存。 */
  useCase(spec: FigureSpec, state: FigureState, reuse:boolean) {
    if (this.disposed) return;
    if (reuse !== this.reuse) { this.reuse = reuse; this.request(); }
    if (this.spec === spec) { this.sync(state); return; }
    this.input.cancel();
    this.camera = new CameraMotion();
    this.previousRoute = reuse && this.spec.nodes ? this.state.tour.path : undefined;
    this.setPlaying(false);
    this.spec = spec;
    this.state = this.committed = state;
    this.installPlan(state);
    this.failed = false;
    this.publish();
    this.request();
  }
  sync(state: FigureState) {
    if (this.disposed || state === this.committed || state === this.state) return;
    this.camera.stop();
    this.setPlaying(false);
    this.input.cancel();
    if(this.spec.logic)this.installPlan(state);
    this.state = this.committed = state;
    this.publish();
    this.request();
  }
  pause = () => {
    if (!this.playing && this.committed === this.state) return;
    this.setPlaying(false);
    this.commit();
    if (!this.disposed && !this.failed) this.publish();
  };
  direction(): Direction { return direction(this.lesson,this.state.tour); }
  private locate(tour: Tour, view = this.state.view): FigureState {
    return { ...this.state,view,...clockFor(this.lesson,tour,this.def.rate,this.def.maxStep) };
  }
  private change(state: FigureState) {
    this.state = state;
    this.commit();
    this.publish();
    this.request();
  }
  private land(tour: Tour, play = false, smooth = true, view = this.state.view) {
    if (smooth && tour.mode==='guide' && (this.lesson.scene || this.lesson.graph)) this.camera.start(true);
    else this.camera.stop();
    this.setPlaying(play);
    this.change(this.locate(tour, this.lesson.scene || view.selected < 0 ? view : {...view,selected:-1}));
  }
  toggle = () => {
    if (this.failed || this.disposed || !this.detach) return;
    if (this.playing) { this.pause(); return; }
    const d = this.direction();
    if (awaitingChoice(d)) return;
    if (d.ended || this.readout.done) { this.restart(); return; }
    if (d.tour.compare!==undefined) this.state = { ...this.state,tour:{...d.tour,compare:undefined} };
    if ((this.spec.kind === 'chart' || (this.lesson.graph && this.lesson.route)) && this.state.view.selected >= 0) {
      this.state = {...this.state,view:{...this.state.view,selected:-1}};
    }
    this.setPlaying(true);
    this.publish();
    this.request();
  };
  /** 讲解按幕前进，三维全图仍可逐帧检查运动。 */
  step = (n = 1) => {
    if (!this.detach || !Number.isInteger(n)) return;
    const d = this.direction();
    if (d.raw) { this.jump(this.state.step+n); return; }
    this.chapter(offsetStage(this.lesson.chapters,d.tour,n));
  };
  read = (id:number) => {
    if (!this.detach || this.predicting) return;
    const target=readStage(this.lesson,this.state.tour,id,this.state.view);
    if (target) this.land(target,false,true,this.defaultView());
  };
  chapter = (i: number) => {
    const t = this.state.tour;
    if (!this.detach || !Number.isSafeInteger(i) || i < 0 || i >= t.path.length) return;
    this.land(seekTour(this.lesson,t,i));
  };
  jump = (position: number) => {
    if (!this.detach || !Number.isFinite(position)) return;
    this.land(seekProgress(this.lesson,this.state,this.def,position),false,false);
  };
  go = (target: number) => {
    if (!this.detach) return;
    const pick=pickChapter(this.lesson,this.direction(),target,this.playing);
    if (!pick) return;
    if (pick.kind==='compare') return this.compare(pick.reject);
    if (pick.kind==='visit') return this.land(pick.tour,pick.play);
    this.pause();
    const v=this.state.view;
    this.move({...v,selected:v.selected===target ? -1 : target},true);
  };
  compare = (index:number) => {
    if (!this.detach || !Number.isSafeInteger(index)) return;
    const d = this.direction();
    if (d.tour.mode!=='guide' || !d.chapter.decision?.reject[index]) return;
    this.pause();
    const compare = d.tour.compare===index ? undefined : index;
    if (this.lesson.scene) this.camera.start(true);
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
    if (this.lesson.scene) this.camera.start(true);
    else this.camera.stop();
    const other = tour.other ?? safeView();
    const next = { ...other, rate:view.rate,labels:view.labels,selected:this.lesson.scene ? other.selected : -1 };
    this.change(this.locate({ ...tour,mode,compare:undefined,other:view },next));
  };
  follow = () => {
    if (!this.detach) return;
    this.camera.start(true);
    this.change(this.locate({ ...this.state.tour,compare:undefined,manual:false },this.defaultView()));
  };
  private defaultView() { return { ...safeView(), rate:this.state.view.rate, labels:this.state.view.labels }; }
  private takeCamera(direct=false): View {
    const {tour,view}=this.state;
    const automatic=this.lesson.scene && tour.mode==='guide' && !tour.manual;
    const pose=(direct && this.camera.stop()) || (automatic && this.scene.appliedView?.());
    if (pose || automatic || tour.compare!==undefined) this.state={...this.state,
      view:pose ? {...pose,selected:view.selected,labels:view.labels,rate:view.rate} : view,
      tour:{...tour,manual:tour.manual || automatic,compare:undefined}};
    return this.state.view;
  }
  reset = () => {
    if (!this.detach) return;
    this.camera.start(true);
    this.setPlaying(false);
    this.input.cancel();
    const params = this.spec.walk?.baseline;
    const next=startingState(this.spec,params?{params}:undefined);
    if(this.spec.logic)this.installPlan(next);
    this.change(next);
  };
  private move(view: View, commit: boolean, wheel=false) {
    const old=this.state.view;
    if (this.state===this.committed && old.selected===view.selected && samePose(old,view)) return;
    this.wheel ||= wheel;
    if (commit) this.camera.start(false,view);
    this.state = { ...this.state, view };
    if (commit) this.commit();
    this.request();
  }
  nudge(x:number,y:number,rotate:boolean) {
    if (this.detach) this.move(pan(this.takeCamera(),x,y,rotate),true);
  }
  zoom = (factor: number) => {
    if (!this.detach || !Number.isFinite(factor) || factor<=0) return;
    const view = this.takeCamera();
    const point = this.scene.zoomAnchor?.(view);
    this.move(zoom(view,factor,point?.x,point?.y,this.lesson.scene),true);
  };
  cycle(delta:number) {
    if (!this.detach) return;
    this.pause();
    this.inspect(nextObject(this.spec,this.state,delta));
  }
  home = () => {
    if (!this.detach) return;
    if (this.state.tour.mode === 'guide') { this.follow(); return; }
    this.move(this.defaultView(), true);
  };
  inspect = (index:number) => {
    if (!this.detach || !Number.isSafeInteger(index)) return;
    if (this.lesson.graph) return this.go(index);
    this.pause();
    if (this.spec.kind === 'chart' || this.spec.nodes && this.spec.logic) {
      const tour = pickValue(this.lesson,this.state.tour,index);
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
  forward = () => { if (this.detach) this.land(seekProgress(this.lesson,this.state,this.def),this.playing); };
  rate = (rate: number) => {
    if (!this.detach || !Number.isFinite(rate)) return;
    this.change({...this.state,view:{...this.state.view,rate:clamp(rate,.125,8)}});
  };
  labels = () => {
    if (this.detach) this.change({...this.state,view:{...this.state.view,labels:this.state.view.labels===0?1:0}});
  };
  focusPoint = (x?:number,y?:number) => {
    if (!this.detach) return;
    const selected=x===undefined || y===undefined ? this.state.view.selected : this.scene.pick?.(x,y)??-1;
    if(selected<0)return this.home();
    const view={...this.takeCamera(true),selected};
    const target=this.scene.zoomAnchor?.(view,true);
    if(!target)return;
    const close=zoom(view,Math.max(1,1.6/view.zoom),target.x,target.y,this.lesson.scene);
    this.move(pan(close,.5-target.x,.5-target.y,false),true);
  };
  center = () => {
    if (!this.detach) return;
    const v=this.state.view;
    const target = this.scene.zoomAnchor?.(v,true);
    if (!target || v.selected < 0) return this.home();
    this.move(pan(v,.5-target.x,.5-target.y,false),true);
  };
  private input = new PlayerInput(() => this.detach ? {
    spec:this.spec, def:this.def, state:this.state, lesson:this.lesson, worker:this.events.worker,
    prepareInput: this.scene.prepareInput,
  } : undefined, (state, lesson) => {
    if (lesson) this.installPlan(state, lesson);
    this.change(state);
  });
  slide = this.input.slide;
  finishInput = this.input.finish;
  series = this.input.series;
  parameter = this.input.parameter;
  experiment = this.input.experiment;
  private installPlan(input:FigureState, lesson = lessonFor(liveSpec(this.spec,input))) {
    this.lesson = lesson;
    this.scene.caseChanged?.();
    this.readout = { text:'' };
    this.previous = 0;
  }
  dispose = () => {
    if (this.disposed) return;
    this.finishInput();
    this.input.cancel();
    this.disposed = true;
    this.pause();
    this.surface.dispose();
    this.position=undefined;
    this.detach?.(); this.detach=undefined;
    cancelAnimationFrame(this.next);
    this.painter.dispose();
  };
}
