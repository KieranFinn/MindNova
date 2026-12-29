import type { Practice } from './model';

const clamp = (min:number,n:number,max:number)=>Math.min(max,Math.max(min,n));
const blend = (previous:number, sample:number)=>previous ? previous*.6+sample*.4 : sample;

// 只记当前连接的近期生成耗时，切换模型即不沿用。无题目、选项、用户标识或长期速度记录。
let latency:{version:number;seconds:number;size:number} | undefined;
export function measured(version:number,elapsedMs:number,size:number) {
  if (!Number.isFinite(elapsedMs) || elapsedMs<=0 || size<1) return;
  const old = latency?.version===version ? latency : undefined;
  const seconds = clamp(.1,elapsedMs/1000,600);
  latency={version,seconds:blend(old ? estimate(old,size):0,seconds),size};
}

// 请求有固定开销，按本批数量折算，给网络抖动留出余量。
function estimate(last:{seconds:number;size:number}, size:number) {
  return last.seconds*(.35+.65*size/last.size);
}

export function planAhead(version:number,secondsPerQuestion:number) {
  const last = latency?.version===version ? latency : {seconds:30,size:5};
  const pace = clamp(1,secondsPerQuestion || 18,120);
  const batch = clamp(2, Math.ceil(estimate(last,5)/pace)+1, 5);
  const lead = clamp(2, Math.ceil(1.15*estimate(last,batch)/pace)+1, 8);
  return {lead,batch};
}

export class AnswerClock {
  private since?:number;
  private seconds=0;
  private owner='';
  start(id:string,now:number) {
    if (this.owner!==id) {
      this.seconds=0;
      this.owner=id;
    }
    this.since=now;
  }
  pause() { this.since=undefined; }
  pick(id:string,now:number) {
    const elapsed = this.since!==undefined && id===this.owner ? (now-this.since)/1000 : 0;
    this.start(id,now);
    if (elapsed>0 && elapsed<180) this.seconds=blend(this.seconds,clamp(1,elapsed,120));
    return this.seconds;
  }
}

export function needsBreak(row:Practice) {
  const cursor=row.cursor;
  return cursor>=3 && row.orders[0].slice(cursor-3,cursor).every((q,i)=>
    !row.disputed.includes(q) && row.items[q].correct!==row.rounds[0][cursor-3+i]);
}
