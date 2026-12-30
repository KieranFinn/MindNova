import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useEvent } from '../../shared/useEvent';
import { onPhone } from '../../shared/shell';
import { DockSurface, DockToggle, useDockItem } from '../interactive/Dock';
import { useConnection } from '../interactive/conversation';
import { Coverage } from './Coverage';
import { act } from '../companion/roam';
import type { PracticeBook } from './book';
import { stage, summary, type Entry, type Change, type Practice } from './model';
import { renderPractice } from './render';
import { focusPractice, onPracticeLeave, readPracticeFocus } from './sync';
import { useSupply, type PracticeSupply } from './useSupply';

interface Props extends PracticeSupply {
  regionId:string;
  previous?:Practice;
  advance?:(row:Practice)=>void;
  book:PracticeBook;
  entries:Entry[];
  active:Entry;
  select:(id:string)=>void;
  frozen:boolean;
  next?:()=>Promise<void>;
  busy:boolean;
  note:string;
  status:ReactNode;
  stop?:()=>void;
  jump:number;
}

export function keepPracticeInView(target:HTMLElement, focus:HTMLElement) {
  const scroll = target.closest<HTMLElement>('.interaction-sheet,.message-scroll');
  if (!scroll) return;
  const box = scroll.getBoundingClientRect(), panel = target.getBoundingClientRect();
  // 手机横屏和放大字体时整张练习卡放不下。优先露出刚刚作答的解析，留有余量才带上题号栏。
  if (onPhone && panel.height>box.height) {
    const { top, bottom } = focus.getBoundingClientRect();
    const choices = focus.matches('.practice-question') && target.querySelector('.practice-choices');
    const end = choices ? choices.getBoundingClientRect().bottom : bottom;
    const room = Math.max(0, box.height - (end - top) - 8);
    const track = target.querySelector<HTMLElement>('.practice-track')?.getBoundingClientRect();
    const gap = track && top>track.top && top-track.top<=room ? top-track.top : Math.min(8, room);
    // scrollTop 会取整。向下取整给并排的题干留出不足一像素的上沿。
    scroll.scrollTop = Math.floor(scroll.scrollTop + top - box.top - gap);
    scroll.dispatchEvent(new Event('scroll'));
    return;
  }
  if (panel.top<box.top || panel.bottom>box.bottom) {
    const top = Math.max(0, Math.min(box.height*.12,box.height-panel.height-16));
    scroll.scrollTop += panel.top-box.top-top;
    scroll.dispatchEvent(new Event('scroll'));
  }
}

export function PracticeCard(props:Props) {
  const {book,entries,active,select,frozen,next,refill,status,note,supplement,busy,adding,stop,cancelExtra,modelVersion,jump} = props;
  const placement = useDockItem(active.title,'practice');
  const { book:figures,cases } = useConnection();
  const scope = active.messageId;
  const card = useRef<HTMLElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const action = useRef<Change['type']>();
  const [seen, ready] = useState(false);
  const [recap, close] = useState(false);
  const [exporting,download] = useState(false);
  const [warning,report] = useState('');
  const disclosure = useId();
  const session = useMemo(()=>book.read(active),[active,book]);
  const snapshot = useSyncExternalStore(session.subscribe,session.get);
  const row = snapshot.row;
  const paths = useSyncExternalStore(cases.subscribe,()=>cases.get(active));
  const index = useSyncExternalStore(figures.subscribe,()=>figures.answer(scope));
  const latest = entries[0].id===active.id && !frozen;
  const playable = !frozen && !snapshot.busy && !snapshot.error;
  const supply = useSupply({activeId:active.id,nodeId:active.nodeId,regionId:props.regionId,latest,
    card,row,modelVersion,supplement,adding,
    refill:latest ? refill:undefined,cancelExtra});
  // 图形状态每秒变化多次，只有实际框架变化时才重新取对应路径。
  const follow = useCallback((notify:()=>void)=>{
    const stops = figures.attached(scope).map(a=>a.session.subscribe(notify));
    return ()=>stops.forEach(stop=>stop());
  },[figures,scope,index.entries]);
  const key = useSyncExternalStore(follow,()=>cases.key(scope));
  const near = seen || placement.pinned;
  const visible = near || !!row;
  useEffect(()=>{
    const element = card.current;
    if (!element) return;
    if (!window.IntersectionObserver) { ready(true); return; }
    const observer = new IntersectionObserver(events=>{
      ready(events.some(e=>e.isIntersecting));
    },{rootMargin:'900px 0px'});
    observer.observe(element);
    return ()=>observer.disconnect();
  },[active.id]);
  useEffect(()=>{
    if (!visible) return;
    if (!session.get().row && !session.get().busy) void session.load();
    return ()=>session.cancelRead();
  },[session,visible]);
  useEffect(()=>{
    if (near && index.known) void cases.load(active);
  },[near,active.id,key,cases,index.known,scope]);
  useEffect(()=>{
    if (!near) cases.release(active);
    return ()=>cases.release(active);
  },[near,active.id,cases]);
  useEffect(()=>onPracticeLeave(active.nodeId,()=>{
    if (readPracticeFocus(active.nodeId)===active.id) close(true);
  }),[active.id,active.nodeId]);
  useLayoutEffect(()=>{ close(false); },[active.id,jump]);

  const submit = useEvent((change:Change)=>{
    if (!row || frozen || session.get().busy || session.get().error || session.get().row!==row) return;
    const current = stage(row.items,row);
    action.current = change.type;
    close(false);
    let link:string | undefined, reply:'nod'|'tilt'|undefined;
    if (change.type==='pick' && !current.done) {
      const question = current.current;
      const missed = row.items[question].correct!==change.choice;
      reply = missed ? 'tilt' : 'nod';
      if (missed || cases.focus(scope) || cases.follows(scope)) {
        link = cases.show(row,question,change.choice,row.cursor+1,missed?'auto':'stay');
      } else cases.back(scope);
    } else if (change.type==='dispute' || change.type==='retry') {
      cases.back(scope);
      supply.off();
      if (adding) stop?.();
    }
    const pending = session.change(change,link,link ? cases.focus(scope)?.active.get().state.tour.index : undefined);
    if (!pending) return;
    void pending.then(ok=>{
      if (ok && reply) act(reply);
      if (!ok || !card.current || card.current.dataset.practice!==row.id) return;
      if (change.type==='dispute') void cases.load(active,true);
      const nextRow = session.get().row;
      if (change.type==='pick' && nextRow) supply.afterPick(nextRow);
    });
  });
  const current = row && stage(row.items,row);
  useLayoutEffect(()=>{
    if (row && current?.done && !snapshot.busy && !snapshot.error && !frozen && row.rounds.length===1)
      props.advance?.(row);
  },[row,current?.done,props.advance,snapshot.busy,snapshot.error,frozen]);
  const supplying = adding || supply.preparing;
  const coverage = useMemo(()=>{
    if (!row || !key || paths.key!==key || paths.failed) return;
    const linked = new Set<number>(), gaps = new Set<number>();
    for (const {row:link} of paths.links) {
      if (row.items[link.question]?.id===link.questionId) linked.add(link.question);
    }
    if (!paths.loading) row.items.forEach((_,i)=>{
      if (!linked.has(i) && !row.disputed.includes(i)) gaps.add(i);
    });
    return {linked,gaps};
  },[row,key,paths]);
  useLayoutEffect(()=>{
    const target = mount.current;
    if (!target) return;
    if (!row) { target.replaceChildren(); return; }
    const changed = action.current;
    if (!snapshot.busy) action.current=undefined;
    renderPractice(target,row,row,submit,!!changed && !snapshot.busy,{
      scope:row.id,pending:snapshot.pending,failed:!!snapshot.error,allowDispute:!frozen,gaps:coverage?.gaps,
      supplying,previous:props.previous,
      locate:(question,choice,order,attempt)=>{
        if (!coverage?.linked.has(question)) return;
        return ()=>cases.show(row,question,choice,order,'explicit',attempt,true);
      },
      inspect:(question,choice,order,attempt)=>{
        cases.show(row,question,choice,order,cases.follows(scope)?'stay':'auto',attempt,true);
      },
    });
    if (changed && !snapshot.busy && !snapshot.error && changed!=='dispute') {
      const pick = changed==='pick' ? '.practice-feedback':'.practice-question';
      const keep = target.querySelector<HTMLElement>(pick);
      const page = target.ownerDocument;
      if (!keep || (page.activeElement!==page.body && !card.current?.contains(page.activeElement))) return;
      keep.focus({preventScroll:true});
      if (card.current) keepPracticeInView(card.current, keep);
    }
  },[row,active.id,cases,coverage,frozen,snapshot.busy,snapshot.error,snapshot.pending,submit,supplying,props.previous]);
  const saveFile = async ()=>{
    if (!row || exporting) return;
    report('');
    download(true);
    try {
      const { exportPractice } = await import('./export');
      await exportPractice({title:row.title,items:row.items.filter((_,i)=>!row.disputed.includes(i))});
    } catch { report('暂时无法导出，可再试一次。'); }
    finally { download(false); }
  };
  const further = latest && row && !busy && !supplying && current?.done;
  const more = !!row?.extendable && !!refill;
  return <DockSurface placement={placement}>
    <section className="practice-card" aria-label={'练习 · '+active.title} ref={card} tabIndex={-1}
      data-practice={active.id} data-revision={row?.revision}>
      <div className="practice-heading">
        <strong>{active.title}</strong>
        {entries.length>1 && <select aria-label="切换练习组" value={active.id} disabled={busy || snapshot.busy || !!snapshot.error}
          onChange={e=>{
            supply.off();
            cases.back(scope);
            report('');
            focusPractice(active.nodeId,e.target.value);
            select(e.target.value);
          }}>
          {entries.map(entry=><option key={entry.id} value={entry.id}>第 {entry.number} 组</option>)}
        </select>}
        <DockToggle placement={placement} />
      </div>
      {recap && row && row.cursor>0 && !current?.done &&
        <div className="practice-recap">{summary(row,row)} · 下次从第 {row.cursor+1} 题继续</div>}
      {row?.shortfall && <div className="practice-muted">当前材料只支持 {row.items.length} 道不同的题，先从这里开始。</div>}
      <div className="practice-body" ref={mount} data-frozen={frozen || !!snapshot.error || undefined}
        aria-busy={snapshot.busy || undefined}
        onClickCapture={event=>{
          const target = event.target;
          if (!playable && target instanceof Element && target.closest('.practice-option,.practice-retry,.practice-help')) {
            event.preventDefault();
            event.stopPropagation();
          }
        }} />
      {!row && !snapshot.error && <div className="practice-pending" role="status">正在读取本机练习…</div>}
      {paths.failed && <div className="practice-warning" role="status">图解路径暂未读到，仍可答题。
        <button type="button" className="text-button" onClick={()=>void cases.load(active,true)}>重新读取</button></div>}
      {snapshot.error && <div className="practice-warning" role="alert">{snapshot.error}
        <button type="button" className="text-button" onClick={session.retry}>
          {snapshot.conflict?'读取最新进度':'重试保存'}</button>
        {!snapshot.conflict && <button type="button" className="text-button" onClick={session.discard}>放弃未保存的操作</button>}</div>}
      {warning && <div className="practice-warning" role="alert">{warning}</div>}
      {status}
      {row && <div className="practice-actions">
        {further && <><button type="button" className="text-button illustration-trigger"
          disabled={!next || !playable} aria-describedby={onPhone ? undefined : disclosure} onClick={()=>{
            supply.off();
            if (more) void refill(row);
            else void next?.();
          }}>{more?'再来几个例子':'继续练习'}</button>
          {!onPhone && <span role="tooltip" id={disclosure} className="illustration-cost">{more?supplement:note}</span>}
          {!onPhone && more && <span className="practice-muted">续题会向当前模型发送最多两个待复验考点，可能收费。</span>}</>}
        {busy && <button type="button" className="text-button" onClick={stop} disabled={!stop}>{adding?'停止补题':'停止生题'}</button>}
        {supply.control}
        {coverage && <Coverage key={row.id} entries={entries} active={row} framework={key} />}
        <button type="button" className="text-button" onClick={saveFile} disabled={exporting || row.disputed.length===row.items.length}
          title="保存离线练习，跳过存疑题，不包含作答记录">导出练习</button>
      </div>}
    </section>
  </DockSurface>;
}
