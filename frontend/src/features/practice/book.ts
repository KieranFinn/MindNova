import { ApiError, errorText } from '../../shared/api/core';
import { practiceById, practiceIndex, savePractice } from '../../shared/api/practice';
import { checkPractice, stage, type Change, type Entry, type Practice, type Save } from './model';
import { focusPractice, precedingWrite, prunePractice, recoverAttempt, releasePractice, rememberAttempt, trackPractice } from './sync';
import { Changes } from '../interactive/session';

type Snapshot = { row?:Practice; busy?:boolean; error?:string; conflict?:boolean; pending?:number };

/** 点选当下显示反馈。下一题由本机服务端权威回执决定，永远不让调用方篡改已提交的历史。 */
class PracticeSession extends Changes {
  private value:Snapshot = {};
  private reading?:AbortController;
  private pending?:Save;
  private saving?:Promise<boolean>;
  constructor(readonly entry:Entry,private regionId:string) { super(); }
  get = () => this.value;
  private set(value:Snapshot) { this.value = value; this.changed(); }
  receive(row:Practice) {
    if (!checkPractice(row,this.entry)) throw new Error('练习与当前回答不匹配，请重新读取。');
    this.pending = undefined;
    this.set({ row });
  }
  /** 在生成期间已提交的新答案优先。结果只可追加题库，不可覆盖其他窗口更新的尝试。 */
  async append(row:Practice) {
    if (this.saving) await this.saving;
    const source = this.value.row;
    if (!source || this.value.busy || this.value.error) return;
    if (source.items.length>=row.items.length && source.revision>=row.revision) return;
    if (source.revision>row.revision || source.items.some((item,i)=>item.id!==row.items[i]?.id)) {
      await this.load();
      return;
    }
    this.receive(row);
  }
  load = async (discard=false) => {
    if (this.value.busy && !this.reading) return;
    this.reading?.abort();
    const request = new AbortController();
    this.reading = request;
    this.set({ row:this.value.row, busy:true });
    try {
      await precedingWrite(this.entry.nodeId,this.entry.id);
      if (request.signal.aborted) return;
      const row = await practiceById(this.entry.nodeId,this.regionId,this.entry.id,request.signal);
      if (!request.signal.aborted) {
        const draft = discard ? undefined : recoverAttempt(row.id,this.regionId,row.revision);
        if (draft && checkPractice(row,this.entry)) {
          this.pending=draft;
          this.set({row,pending:this.picked(row,draft),error:'上次操作还没有保存，可以重试或放弃这次操作。'});
        } else {
          this.receive(row);
          releasePractice(this.entry.nodeId,this.entry.id);
        }
      }
    } catch (cause) {
      if (!request.signal.aborted) this.set({row:this.value.row,conflict:true,error:errorText(cause,'无法读取练习。')});
    } finally { if (this.reading===request) this.reading=undefined; }
  };
  cancelRead() {
    this.reading?.abort();
    if (this.reading) this.set({row:this.value.row});
    this.reading = undefined;
  }
  change(action:Change,caseId?:string,caseStep?:number) {
    const { row,busy,error } = this.value;
    if (!row || busy || error) return;
    const question = action.type==='dispute' ? action.question : stage(row.items,row).current;
    const item = row.items[question];
    if (action.type!=='retry' && !item) return;
    focusPractice(row.nodeId,row.id);
    const move:Save = {kind:action.type,requestId:crypto.randomUUID()};
    if (action.type!=='retry') move.questionId=item.id;
    if (action.type==='pick') {
      move.optionId=item.options[action.choice].id;
      move.caseId=caseId;
      move.caseStep=caseStep;
    }
    return this.write(row,move);
  }
  retry = () => {
    if (this.value.busy) return;
    if (this.value.conflict || !this.value.row || !this.pending) void this.load(true);
    else void this.write(this.value.row,this.pending);
  };
  discard = () => {
    if (!this.value.busy) void this.load(true);
  };
  private picked(source:Practice,move:Save) {
    const item = source.items[source.orders[source.orders.length-1][source.cursor]];
    if (move.kind!=='pick' || !item || item.id!==move.questionId) return;
    const choice=item.options.findIndex(o=>o.id===move.optionId);
    return choice>=0 ? choice:undefined;
  }
  private write(source:Practice,move:Save) {
    this.pending=move;
    rememberAttempt(source.id,{nodeId:source.nodeId,regionId:this.regionId,revision:source.revision,action:move});
    this.set({row:source,busy:true,pending:this.picked(source,move)});
    const task = this.commit(source,move);
    this.saving = trackPractice(source.nodeId,source.id,task);
    return this.saving;
  }
  private async commit(source:Practice, move:Save):Promise<boolean> {
    try {
      const row = await savePractice(source,this.regionId,move);
      if (row.revision!==source.revision+1) throw new ApiError('练习有新进度。',409);
      this.receive(row);
      if (['pick','hint','reveal','dispute'].includes(move.kind)) window.dispatchEvent(new Event('mindnova:study'));
      return true;
    } catch (cause) {
      const conflict = cause instanceof ApiError && [404,409,422].includes(cause.status);
      this.set({row:source,pending:this.value.pending,conflict,
        error:conflict ? '练习有变化，请读取最新进度。' : '本次操作还未保存，可重试。'});
      return false;
    }
  }
}

type Index = { ready:boolean; error?:string; entries:Map<string,Entry[]> };
type Listing = { ready:boolean; error?:string; entries?:Entry[] };
const sameEntry = (a:Entry, b:Entry) =>
  a.id===b.id && a.messageId===b.messageId && a.sourceRevision===b.sourceRevision &&
  a.nodeId===b.nodeId && a.revision===b.revision && a.number===b.number && a.title===b.title;
const group = (messageId:string,revision:string) => messageId.length + ':' + messageId + revision;

/** 一个节点只取一次目录。按回答修订号隔离，不给新消息挂上旧题。 */
export class PracticeBook extends Changes {
  private index:Index = {ready:false,entries:new Map()};
  private sessions = new Map<string,PracticeSession>();
  private groups = new Map<string,Listing>();
  private empty: Listing = {ready:false};
  private messages = new Set<string>();
  private active?: AbortController;
  constructor(private nodeId:string, private regionId:string) { super(); }
  get = () => this.index;
  hasMessage(messageId:string) {
    return this.messages.has(messageId);
  }
  forMessage(messageId:string,revision:string) {
    return this.groups.get(group(messageId,revision)) ?? this.empty;
  }
  /** 空目录共用就绪和异常状态。重读相同条目时保留卡片的订阅和选择。 */
  private update(next:Index) {
    const groups = new Map<string,Listing>();
    const {ready,error} = next;
    if (this.empty.ready!==ready || this.empty.error!==error) this.empty={ready,error};
    this.messages.clear();
    for (const [key,entries] of next.entries) {
      const last=this.groups.get(key);
      const prior=last?.entries;
      const same=prior && (prior===entries || (prior.length===entries.length && entries.every((item,i)=>sameEntry(item,prior[i]))));
      this.messages.add(entries[0].messageId);
      groups.set(key,same && last.ready===ready && last.error===error ? last : {...this.empty,entries:same?prior:entries});
    }
    this.groups=groups;
    this.index=next;
    this.changed();
  }
  read(entry:Entry) {
    if (entry.nodeId !== this.nodeId) throw new Error('请重新打开原回答。');
    let session = this.sessions.get(entry.id);
    if (!session || session.entry.messageId!==entry.messageId || session.entry.sourceRevision!==entry.sourceRevision) {
      session = new PracticeSession(entry,this.regionId);
      this.sessions.set(entry.id,session);
    }
    return session;
  }
  attach(row:Practice) {
    const { id,nodeId,messageId,sourceRevision,number,title,revision } = row;
    const entry = { id,nodeId,messageId,sourceRevision,number,title,revision };
    this.read(entry).receive(row);
    const entries = new Map(this.index.entries);
    const key = group(messageId,sourceRevision);
    entries.set(key,[entry,...(entries.get(key) ?? []).filter(x=>x.id !== id)]);
    this.update({ ready:true, entries });
    if (this.active) void this.load();
  }
  load = async () => {
    this.active?.abort();
    const job = new AbortController();
    this.active = job;
    let next:Index;
    try {
      const rows = await practiceIndex(this.nodeId,this.regionId,job.signal);
      if (job.signal.aborted) return;
      const entries = new Map<string,Entry[]>();
      const ids = new Set<string>();
      for (const row of rows) {
        if (row.nodeId !== this.nodeId) continue;
        ids.add(row.id);
        const key = group(row.messageId,row.sourceRevision);
        const list = entries.get(key) ?? [];
        list.push(row);
        entries.set(key,list);
      }
      prunePractice(this.nodeId,this.regionId,ids);
      next = {ready:true,entries};
    } catch (cause) {
      if (job.signal.aborted) return;
      next = {...this.index,error:errorText(cause,'练习记录暂时无法读取。')};
    } finally { if (this.active === job) this.active = undefined; }
    this.update(next);
  };
  close = () => {
    this.active?.abort();
    for (const session of this.sessions.values()) session.cancelRead();
  };
}
