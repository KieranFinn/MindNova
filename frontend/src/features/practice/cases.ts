import { calm } from '../../shared/motion';
import { caseIndex, savePosition, viewedCase } from '../../shared/api/practice';
import { validWalk } from '../interactive/caseWalk';
import type { CaseWalk, FigureSpec } from '../interactive/contract';
import type { FigureLibrary, FigureSession } from '../interactive/library';
import { Changes } from '../interactive/session';
import { startingState, type FigureState } from '../interactive/state';
import type { Entry, Practice } from './model';
import { focusPractice } from './sync';

export interface CaseRecord {
  id:string;
  practiceId:string;
  question:number;
  questionId:string;
  figureId:string;
  framework:string;
  walk:CaseWalk;
  targets:Record<string,number>;
  state:Partial<FigureState>;
  revision:number;
  fromCase?:string | null;
}

type Position = { state:FigureState; failed?:boolean };

/** 不改原图现场，也不走原图版本通道。切换后暂停的最后一帧仍写回它自己的案例。 */
export class CaseSession extends Changes {
  private value:Position;
  private dirty = false;
  private writing = false;
  private timer?:ReturnType<typeof setTimeout>;
  readonly spec:FigureSpec;
  private seen = false;
  private earlierChoice?:string;
  constructor(readonly row:CaseRecord, readonly source:FigureSession, private book:FigureLibrary) {
    super();
    const { record } = source.get();
    this.spec = { ...record.spec, walk:row.walk };
    if (record.framework !== row.framework || !validWalk(this.spec)) throw new Error('案例与当前框架不匹配。');
    this.seen = !!row.state.tour;
    this.value = {state:startingState(this.spec,row.state.tour ? row.state : { params:row.walk.baseline })};
  }
  get = () => this.value;
  get releasable() { return !this.dirty && !this.writing && !this.value.failed; }
  prepare(choice:string,previous?:CaseSession) {
    const target = this.row.targets[choice];
    const changedMistake = this.earlierChoice!==undefined && this.earlierChoice!==choice && target!==undefined;
    this.earlierChoice = choice;
    if (this.seen && !changedMistake) return false;
    const current = previous?.source===this.source ? previous.get().state : this.source.get().state;
    const { state } = this.value;
    const tour = { ...state.tour,mode:'guide' as const,manual:false,compare:undefined,index:target ?? 0,elapsed:0 };
    // 新题沿用二维布局和缩放。三维跟随本题部件，只继承播放偏好，不继承上一题的物理参数。
    const view = this.spec.nodes ? {...current.view,selected:-1} :
      { ...state.view,rate:current.view.rate,labels:current.view.labels,selected:-1 };
    const params = this.spec.nodes ? current.params : state.params;
    this.seen = true;
    this.change(startingState(this.spec,{...state,params,view,tour}));
    return true;
  }
  change = (state:FigureState) => {
    if (this.value.state===state) return;
    this.value = {state,failed:this.value.failed};
    this.dirty = true;
    this.changed();
    clearTimeout(this.timer);
    if (!this.value.failed) this.timer = setTimeout(this.flush,310);
  };
  flush = async () => {
    clearTimeout(this.timer);
    if (!this.dirty || this.writing) return;
    this.writing = true;
    const { state } = this.value;
    try {
      const result = await savePosition(this.book.nodeId,this.book.regionId,this.row,state);
      if (result.revision!==this.row.revision+1) throw new Error('进度已有更新。');
      this.row.revision = result.revision;
      const prior = this.row.state.params ?? this.row.walk.baseline ?? {};
      if (this.spec.kind==='scene' && Object.entries(state.params).some(([key,value])=>prior[key]!==value)) {
        window.dispatchEvent(new Event('mindnova:study'));
      }
      this.row.state = state;
      this.dirty = this.value.state!==state;
      if (this.value.failed) { this.value={state:this.value.state}; this.changed(); }
    } catch {
      this.value = {state:this.value.state,failed:true};
      this.changed();
    } finally {
      this.writing = false;
      if (this.dirty && !this.value.failed) void this.flush();
    }
  };
}

type Paths = { key:string; links:CaseSession[]; loading?:boolean; failed?:boolean };
export type Choice = {
  active:CaseSession;
  available:CaseSession[];
  order:number;
  choice:number;
  optionId:string;
  attempt:number;
  reveal:'auto'|'explicit'|'stay';
  play:boolean;
  serial:number;
};
const empty:Paths = {key:'',links:[]};

export class CaseLibrary extends Changes {
  private paths = new Map<string,Paths>();
  private selected = new Map<string,Choice>();
  private cache = new Map<string,CaseSession>();
  private loading = new Map<string,AbortController>();
  private sequence = 0;
  private visible = new Set<string>();
  private pending = new Map<string,{entry:Practice; question:number; choice:number; order:number;
    reveal:Choice['reveal']; attempt:number; manual:boolean}>();
  follow(messageId:string) {
    this.visible.add(messageId);
    return ()=>{ this.visible.delete(messageId); };
  }
  follows(messageId:string) { return this.visible.has(messageId); }
  constructor(readonly book:FigureLibrary) { super(); }
  get = (entry:Entry) => this.paths.get(entry.id) ?? empty;
  focus = (messageId:string) => this.selected.get(messageId);
  /** 只释放已持久化且不在播放器中的案例，切回时按该案例自己的镜头和步骤恢复。 */
  release(entry:Entry) {
    if (this.pending.get(entry.messageId)?.entry.id===entry.id ||
        this.selected.get(entry.messageId)?.active.row.practiceId===entry.id) return;
    this.loading.get(entry.id)?.abort();
    this.loading.delete(entry.id);
    this.prune(entry.id,[]);
    if (this.paths.delete(entry.id)) this.changed();
  }
  private prune(practiceId:string,live:CaseSession[]) {
    const keep = new Set(live);
    for (const [id,session] of this.cache) {
      if (session.row.practiceId===practiceId && !keep.has(session) && session.releasable) this.cache.delete(id);
    }
  }
  private frames(messageId:string) {
    return this.book.attached(messageId).map(a=>a.session).filter(v=>!!v.get().record.spec.walk);
  }
  key = (messageId:string) => this.frames(messageId).map(v=>{
    const {record} = v.get();
    return record.id + '.' + record.framework;
  }).join(',');
  /** 同一组题一次从本机批量读完，播放和来回切换不需要等待模型或重新读取路径。 */
  load = async (entry:Entry, force = false) => {
    const key = this.key(entry.messageId), cached = this.get(entry);
    if (!force && cached.key===key && !cached.failed && (this.loading.has(entry.id) || !cached.loading)) return;
    this.loading.get(entry.id)?.abort();
    if (!key) {
      this.loading.delete(entry.id);
      this.paths.delete(entry.id);
      this.back(entry.messageId);
      this.prune(entry.id,[]);
      this.changed();
      return;
    }
    const request = new AbortController();
    this.loading.set(entry.id, request);
    this.paths.set(entry.id, {key,links:cached.key===key ? cached.links : [],loading:true});
    this.changed();
    try {
      const rows = await caseIndex(entry,this.book.regionId,request.signal);
      if (request.signal.aborted) return;
      if (key!==this.key(entry.messageId)) { void this.load(entry,true); return; }
      const figures = this.frames(entry.messageId);
      const links:CaseSession[] = [];
      for (const row of rows) {
        const source = figures.find(s=>s.get().record.id===row.figureId && s.get().record.framework===row.framework);
        if (!source || row.practiceId!==entry.id || !Number.isInteger(row.question) || row.question<0 || !row.questionId) continue;
        let session = this.cache.get(row.id);
        try {
          if (!session || session.source!==source) {
            session = new CaseSession(row,source,this.book);
            this.cache.set(row.id,session);
          }
          links.push(session);
        } catch { /* 一条不适用的案例不能影响其他题。 */ }
      }
      const selection = this.focus(entry.messageId);
      if (selection?.active.row.practiceId===entry.id && !links.includes(selection.active)) this.back(entry.messageId);
      this.prune(entry.id,links);
      this.paths.set(entry.id,{key,links});
      const deferred = this.pending.get(entry.messageId);
      if (deferred?.entry.id===entry.id) this.show(deferred.entry,deferred.question,deferred.choice,deferred.order,
        deferred.reveal,deferred.attempt,deferred.manual);
    } catch {
      if (request.signal.aborted) return;
      if (this.pending.get(entry.messageId)?.entry.id===entry.id) this.pending.delete(entry.messageId);
      this.paths.set(entry.id,{key,links:[],failed:true});
    } finally {
      if (this.loading.get(entry.id)===request) this.loading.delete(entry.id);
    }
    this.changed();
  };
  show(entry:Practice,question:number,choice:number,order:number,reveal:Choice['reveal'],
       attempt=entry.rounds.length,manual=false):string | undefined {
    if (manual) focusPractice(entry.nodeId,entry.id);
    const item = entry.items[question];
    const optionId = item?.options[choice]?.id;
    const key = this.key(entry.messageId), paths = this.get(entry);
    if (!key || !optionId || entry.disputed.includes(question)) { this.back(entry.messageId); return; }
    const available = paths.key===key ? paths.links.filter(link=>link.row.question===question &&
      link.row.questionId===item.id && link.source.get().record.framework===link.row.framework) : [];
    if (!available.length && (paths.loading || paths.key!==key)) {
      // 只延后尚未读到的题。旧题的高亮不能顶替新题，回执只能唤起最后一次选择。
      this.back(entry.messageId);
      this.pending.set(entry.messageId,{entry,question,choice,order,reveal,attempt,manual});
      void this.load(entry);
      return;
    }
    this.pending.delete(entry.messageId);
    const active = available.find(link=>link.row.targets[optionId]!==undefined) ?? available[0];
    if (!active) { this.back(entry.messageId); return; }
    return this.select(entry.messageId,active,available,choice,optionId,order,reveal,attempt,manual);
  }
  switchView(messageId:string,next:CaseSession) {
    const current = this.focus(messageId);
    if (!current?.available.includes(next)) return;
    focusPractice(this.book.nodeId,next.row.practiceId);
    this.select(messageId,next,current.available,current.choice,current.optionId,current.order,'stay',current.attempt,true);
  }
  private select(messageId:string,active:CaseSession,available:CaseSession[],choice:number,optionId:string,order:number,
                 reveal:Choice['reveal'],attempt:number,manual:boolean) {
    const next = active.source.get();
    const before = this.focus(messageId);
    if (next.restoring || next.teaching || next.conflict || next.record.framework!==active.row.framework) {
      if (before && before.active.row.questionId!==active.row.questionId) this.back(messageId);
      return;
    }
    if (before) {
      if (before.active.source!==active.source) this.book.pause(before.active.source);
      void before.active.flush();
    }
    this.book.pause(active.source);
    const fresh = active.prepare(optionId,before?.active);
    const play = fresh && (reveal!=='stay' || this.follows(messageId)) && !calm();
    this.selected.set(messageId,{active,available,choice,optionId,order,reveal,attempt,play,serial:++this.sequence});
    this.changed();
    if (manual) {
      // 查看属于弱证据；即使本地写入暂时失败，也不阻断查看、重复记分或发起远程操作。
      void viewedCase(this.book.nodeId,this.book.regionId,active.row,attempt,order,
        active.get().state.tour.index).catch(()=>undefined);
    }
    return active.row.id;
  }
  back = (messageId:string) => {
    this.pending.delete(messageId);
    const current = this.focus(messageId);
    if (!current) return;
    this.book.pause(current.active.source);
    void current.active.flush();
    this.selected.delete(messageId);
    this.changed();
  };
  flush = () => { for (const item of this.cache.values()) void item.flush(); };
  close = () => {
    for (const job of this.loading.values()) job.abort();
    this.loading.clear();
    this.pending.clear();
    this.flush();
  };
}
