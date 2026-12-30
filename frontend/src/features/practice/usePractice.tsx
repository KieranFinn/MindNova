import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEvent } from '../../shared/useEvent';
import { ApiError, isLost } from '../../shared/api/core';
import { generatePractice, type Advance } from '../../shared/api/practice';
import { preferences } from '../../shared/preferences';
import { onPhone } from '../../shared/shell';
import { automationMode } from '../../shared/automation';
import type { Message } from '../../shared/types';
import { AnalysisSettings, Disclosure } from '../analysis/AnalysisAccess';
import { TaskElapsed, useBackgroundAction } from '../analysis/BackgroundTasks';
import { useConnection } from '../interactive/conversation';
import { stage, type Practice } from './model';
import { keepPracticeInView, PracticeCard } from './PracticeCard';
import { focusPractice } from './sync';
import { paused, recipient } from './preferences';
import { measured } from './pace';
import './practice.css';

type More = { row:Practice; plan?:Advance };
type Origin = { stopPreload?:()=>void; continuous?:boolean };
const supplementPhase = '正在准备新例子，当前题可以继续。';
const supplementPaths = '正在为新例子准备图解路径…';

/** 已有练习只定位。生成由主动操作或成功保存的真实作答触发，不从挂载、预览或恢复调用模型。 */
export function usePractice(message:Message, drawing:boolean) {
  const settings = useContext(AnalysisSettings);
  const { practice,book,held,ask,cases } = useConnection();
  const index = useSyncExternalStore(practice.subscribe,()=>practice.forMessage(message.id,message.revision ?? ''));
  const entries = index.entries;
  const latest = entries?.[0];
  const origin = useRef<Origin>();
  useLayoutEffect(()=>{
    const current:Origin = {};
    origin.current = current;
    return ()=>{
      origin.current = undefined;
      // 只有按需备题依赖当前卡片的可见性，手动操作可以在其他会话继续。
      current.stopPreload?.();
    };
  },[practice,message.id,message.revision]);
  const access = useBackgroundAction('practice',{
    nodeId:message.nodeId,regionId:book.regionId,messageId:message.id,revision:message.revision,
  }, result=>{
    if (result.status==='cancelled') return;
    // 切回后任务可能刚在旧视图完成。只从本机取回，保留正在作答或有未保存操作的卡片。
    void practice.load();
    if (latest) {
      const session = practice.read(latest);
      if (!session.get().error) void session.load();
      if (book.attached(message.id).length) void cases.load(latest,true);
    }
    if (book.attached(message.id).length) void book.load();
  });
  const adding = access.running && (access.phase===supplementPhase || access.phase===supplementPaths);
  const automatic = adding && !!origin.current?.continuous;
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [selected,choose] = useState('');
  const [jump,locate] = useState(0);
  const available = !drawing && book.nodeId===message.nodeId && !!message.revision && !!access.target && !!ask && !held;
  const first = !latest && !index.error;
  // 大组已接近存储上限时提前准备下一组。重开时先回到上一组未答完的题。
  const pendingKey = 'mindnova.practice.join.' + latest?.id;
  const prior = latest && entries?.length && entries.length>1 ? preferences.getItem(pendingKey) : null;
  const entry = entries?.find(item=>item.id===(selected || prior)) ?? latest;
  const [previous,remember] = useState<Practice>();
  const advance = useEvent((last:Practice)=>{
    if (latest && prior===last.id && entry?.id===last.id && latest.id!==last.id) {
      preferences.removeItem(pendingKey);
      remember(last);
      focusPractice(last.nodeId,latest.id);
      choose(latest.id);
    }
  });
  const note = drawing ? '正在生成这条回答的图解，完成后可按新图出题。' : !index.ready ? '正在读取本机练习…' : !ask ? '请等当前回答结束。' :
    access.target?.note ?? '正在读取出题模型…';
  const supplement = (access.target?.note ?? note)
    .replace('不发送作答记录','另带至多两个考点与出题方向，不发个人选项、成绩或用时');
  useLayoutEffect(()=>{
    const box = host.current;
    if (!box || !jump) return;
    const show = box.querySelector<HTMLButtonElement>('[data-dock-reveal]');
    if (show) show.click();
    else {
      const question = onPhone && box.querySelector<HTMLElement>('.practice-question');
      if (question) keepPracticeInView(box,question);
      else box.scrollIntoView({block:onPhone?'start':'nearest'});
      box.querySelector<HTMLElement>('.practice-card')?.focus({preventScroll:true});
    }
  },[jump]);
  const cancelExtra = useEvent(()=>origin.current?.stopPreload?.());
  useEffect(()=>{
    if (!ask || held) cancelExtra();
  },[ask,held,cancelExtra]);

  const start = useEvent(async (more?:More) => {
    if (!available || !index.ready || access.running || !message.revision) return;
    if (more && (latest?.id!==more.row.id || entry?.id!==more.row.id || practice.read(entry).get().row!==more.row ||
        !(more.plan ? automationMode()==='explore' && settings?.version===access.target?.version && !!recipient(settings) && !paused(more.row.id)
          : more.row.extendable))) return;
    const here = origin.current;
    if (!here) return;
    const work = access.begin(more ? supplementPhase : '正在根据这轮问答准备练习和解析…');
    if (!work) return;
    if (more?.plan) {
      here.stopPreload = work.stop;
      here.continuous = true;
    }
    const started = performance.now();
    try {
      const row = await generatePractice(message.nodeId,{
        regionId:book.regionId,messageId:message.id,revision:message.revision,
        previousId:latest?.id,modelVersion:work.version,
        refill:more ? {count:more.row.items.length,revision:more.row.revision,automatic:!!more.plan,
          ...(more.plan ?? {scope:'focus_once' as const})} : undefined,
      },work.signal,()=>work.progress(more ? supplementPaths : '正在准备图解路径…'));
      if (row.nodeId!==message.nodeId || row.messageId!==message.id || row.sourceRevision!==message.revision) {
        throw new Error('原回答已变动，请重新读取。');
      }
      const rollover = more && row.id!==more.row.id;
      if (rollover && (!more.plan || more.row.items.length<31 || row.number!==more.row.number+1)) {
        throw new Error('练习已经变动。');
      }
      measured(work.version,performance.now()-started,row.items.length-(more && !rollover ? more.row.items.length : 0));
      if (more && rollover) {
        preferences.setItem('mindnova.practice.join.'+row.id,more.row.id);
        if (origin.current===here) {
          choose(more.row.id);
          practice.attach(row);
        }
      } else if (origin.current===here && more) {
        await practice.read(more.row).append(row);
        if (origin.current===here && book.attached(message.id).length) void cases.load(row,true);
      } else if (origin.current===here) {
        cases.back(message.id);
        practice.attach(row);
        if (book.attached(message.id).length) {
          void cases.load(row);
          void book.load();
        }
        choose(row.id);
        const source = latest ? host.current : anchor.current;
        const rect = source?.getBoundingClientRect();
        const area = source?.closest('.message-scroll')?.getBoundingClientRect();
        const focus = source?.ownerDocument.activeElement;
        if (rect && area && rect.bottom>area.top && rect.top<area.bottom &&
            (source?.contains(focus ?? null) || focus===source?.ownerDocument.body)) {
          focusPractice(row.nodeId,row.id);
          locate(n=>n+1);
        }
      }
      work.finish(more ? '新例子已补充。':'练习已生成。');
      return true;
    } catch (error) {
      work.fail(error,more ? '未能补充新例子，请重试。':'没有生成完整的练习，请重试。');
      if (origin.current!==here) return;
      const code = error instanceof ApiError ? error.code ?? '' : '';
      if (isLost(error) || ['practice_changed','operation_committed','stop_unconfirmed'].includes(code)) {
        void practice.load();
        if (more && !practice.read(more.row).get().error) void practice.read(more.row).load();
      }
      return false;
    } finally { here.stopPreload = undefined; here.continuous = false; }
  });
  const trigger = (!held || entry) && <>
    <button ref={anchor} className="text-button illustration-trigger" type="button"
      aria-describedby={!onPhone && first && !access.running ? id : undefined}
      title={entry && !access.running ? '查看这条回答的练习' : index.error ? '重新读取本机练习' : undefined}
      disabled={access.running ? access.stopping : first && (!available || !index.ready)}
      onClick={()=>{
        if (access.waiting) access.check();
        else if (access.running) access.stop();
        else if (entry) { focusPractice(entry.nodeId,entry.id); locate(n=>n+1); }
        else if (index.error) void practice.load();
        else void start();
      }}>{access.waiting ? '核对生题回执' : access.running ? access.stopping ? '正在停止…' : adding ? '停止补题':'停止生题' : entry ? '查看练习' : index.error ? '重读练习' : '生题'}</button>
    {!onPhone && first && !access.running && <span role="tooltip" id={id} className="illustration-cost">{note}</span>}
  </>;
  const feedback = access.waiting ? <div className="answer-scene-progress" role="status">{access.phase}</div> : access.running
    ? <div className="answer-scene-progress">
        <span role="status" title={!onPhone && automatic ? supplement : undefined}>
          {access.stopping ? '正在停止…' : automatic ?
            (access.phase===supplementPaths ? '正在关联图解…' : '正在准备下一批题…') : access.phase}
        </span>
        <TaskElapsed startedAt={access.startedAt} />
        {!onPhone && !automatic && (adding ? <span className="practice-muted">{supplement}</span> : <Disclosure target={access.target} id={id} />)}
      </div>
    : (access.error || access.cancelled) && <div className="answer-scene-error" role={access.cancelled?'status':'alert'}>
        {access.error || '已停止生题。'}
        <button type="button" className="text-button" onClick={access.clear}>收起</button>
      </div>;
  const enabled = available && !index.error && !access.running;
  const content = entry && entries && <div className="practice-origin" ref={host}>
    <PracticeCard book={practice} entries={entries} active={entry} regionId={book.regionId}
      select={key=>{ if (prior) preferences.removeItem(pendingKey); remember(undefined); choose(key); }}
      advance={prior===entry.id ? advance : undefined} previous={entry.id===latest?.id ? previous : undefined}
      frozen={held} next={enabled ? async()=>{ await start(); } : undefined}
      refill={enabled ? (row,plan)=>start({row,plan}) : undefined}
      status={feedback} stop={access.running && !access.stopping && !access.waiting ? access.stop : undefined}
      busy={access.running} adding={adding} note={note} supplement={supplement} cancelExtra={cancelExtra}
      modelVersion={access.target?.version} jump={jump} />
  </div>;
  const linked = useEvent((reveal:boolean) => {
    if (!entry) return;
    const row = practice.read(entry).get().row;
    void cases.load(entry,true);
    if (!row || !reveal) return;
    const { order,answers,misses } = stage(row.items,row);
    const last = misses[misses.length-1];
    if (last===undefined) return;
    const index = order.slice(0,row.cursor).lastIndexOf(last);
    if (index>=0) cases.show(row,last,answers[index],index+1,'auto');
  });
  const links = useSyncExternalStore(cases.subscribe,()=>entry ? cases.get(entry) : undefined);
  // 还没读完时先当作已关联，避免按钮闪一下又消失。
  const hasLinks = !entry || !links?.key || !!links.loading || links.links.length>0;
  return { trigger, running:access.running,status:entry ? null : feedback,content,linked,hasPractice:!!entry,hasLinks };
}
