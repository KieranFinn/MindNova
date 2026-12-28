/** 应用只消费本机返回的题序和选项编号。空白离线练习不含用户记录，使用独立的直线题序。 */
export type Option = { id?:string; version?:number; text:string; why:string };
export type Question = {
  id?:string; version?:number; mode:string; topic:string; prompt:string; clue:string;
  options:Option[]; correct:number; bridge:string;
};
export type Aid = 'unknown' | 'hint' | 'revealed';
export type Progress = {
  rounds:number[][]; cursor:number; orders:number[][]; helps:Record<string,Aid>[]; disputed:number[];
};
export type Deck = { title:string; items:Question[] };
export type Entry = {
  id:string; nodeId:string; messageId:string; sourceRevision:string;
  number:number; title:string; revision:number;
};
export type Practice = Entry & Deck & Progress & {
  legacy:boolean; shortfall:boolean; extendable:boolean; canPreload:boolean; offerPreload:boolean;
};
export type Change = { type:'pick'; choice:number } | { type:'retry'|'hint'|'reveal' } |
  { type:'dispute'; question:number };
export type Save = {
  requestId:string; kind:Change['type']; questionId?:string; optionId?:string; caseId?:string; caseStep?:number;
};

export function checkDeck(deck:Deck) {
  const text = (s:string,limit:number) => typeof s==='string' && !!s.trim() && s.length <= limit*2;
  return !!deck && text(deck.title,72) && Array.isArray(deck.items) && deck.items.length>0 && deck.items.length<=64 &&
    deck.items.every(item=>item && text(item.topic,56) && text(item.prompt,420) && text(item.mode,12)
      && (!item.bridge || text(item.bridge,260)) && (!item.clue || (text(item.clue,140) && item.prompt.includes(item.clue)))
      && Number.isInteger(item.correct) && item.correct>=0 && item.correct<3 && Array.isArray(item.options)
      && item.options.length===3 && item.options.every(o=>o && text(o.text,200) && text(o.why,320)));
}

export function checkPractice(row:Practice,entry:Entry) {
  return row && row.id===entry.id && row.nodeId===entry.nodeId && row.messageId===entry.messageId &&
    row.sourceRevision===entry.sourceRevision && Number.isSafeInteger(row.revision) && row.revision>0 &&
    checkDeck(row) && row.items.every(q=>!!q.id && q.version===1 && q.options.every(o=>!!o.id && o.version===1)) &&
    Array.isArray(row.rounds) && row.rounds.length>0 && row.orders?.length===row.rounds.length &&
    row.helps?.length===row.rounds.length && Array.isArray(row.disputed) && row.rounds.every((picks,round)=>{
      const order = row.orders[round];
      return Array.isArray(picks) && Array.isArray(order) && order.length>0 && picks.length<=order.length &&
        picks.every(n=>Number.isInteger(n) && n>=0 && n<3) &&
        order.every(n=>Number.isInteger(n) && n>=0 && n<row.items.length);
    }) && row.rounds[row.rounds.length-1].length===row.cursor;
}

export function stage(items:Question[], progress:Progress) {
  const { rounds, orders:history, cursor, helps, disputed } = progress;
  const last = rounds.length-1;
  const order = history[last], answers = rounds[last], current = order[cursor];
  const latest = new Map<number,number>();
  answers.forEach((_,i)=>latest.set(order[i],i));
  const misses = Array.from(latest).filter(([q,i])=>!disputed.includes(q) &&
    (answers[i]!==items[q].correct || ['hint','revealed'].includes(helps[last][i]))).map(([q])=>q);
  return { order,answers,history,misses,current,done:cursor===order.length,retry:order.length<items.length };
}

export function summary(deck:Deck, progress:Progress) {
  const { misses,order,answers } = stage(deck.items,progress);
  if (progress.disputed.length===deck.items.length) return '这组题已标记存疑。';
  const topics = [...new Set(misses.map(q=>deck.items[q].topic))].slice(0,2);
  if (topics.length) return '可以换个例子再看「' + topics.join('」「') + '」';
  const topicsSeen = [...new Set(order.slice(0,answers.length).filter(q=>!progress.disputed.includes(q))
    .map(q=>deck.items[q].topic))].slice(-2);
  return topicsSeen.length ? '已练过「'+topicsSeen.join('」「')+'」' : '上次的题目还在这里。';
}

export function helpAt(progress:Progress, round:number, position:number) {
  const assist = progress.helps[round][position];
  const order = progress.orders[round];
  if (assist==='hint') return '看过提示';
  if (assist==='revealed') return '已看解析';
  if (assist==='unknown') return '旧版记录';
  if (round || order.slice(0,position).includes(order[position])) return '同题复验';
  return '';
}

/** 单文件导出独立运行。不读取正在进行中的顺序或推荐，不建立原应用的学习记录。 */
export function blank(items:Question[]):Progress {
  return {rounds:[[]],cursor:0,orders:[items.map((_,i)=>i)],helps:[{}],disputed:[]};
}
export function apply(items:Question[],progress:Progress,action:Change):Progress | undefined {
  const {rounds,orders,cursor,helps} = progress;
  const {done,answers,misses} = stage(items,progress);
  if (action.type==='retry') {
    if (!done || rounds.length>=128) return;
    const order = misses.length ? misses : items.map((_,i)=>i);
    return {...progress,rounds:[...rounds,[]],orders:[...orders,order],helps:[...helps,{}],cursor:0};
  }
  if (done || action.type==='dispute') return;
  if (action.type==='pick') {
    if (answers[cursor]!==undefined || !Number.isInteger(action.choice) || action.choice<0 || action.choice>=3) return;
    return {...progress,rounds:[...rounds.slice(0,-1),[...answers,action.choice]],cursor:cursor+1};
  }
  const aid = action.type==='hint' ? 'hint' : 'revealed';
  return {...progress,helps:[...helps.slice(0,-1),{...helps[helps.length-1],[cursor]:aid}]};
}
