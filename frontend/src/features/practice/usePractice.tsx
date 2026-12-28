import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEvent } from '../../shared/useEvent';
import { ApiError, errorText, isLost } from '../../shared/api/core';
import { generatePractice } from '../../shared/api/practice';
import type { Message } from '../../shared/types';
import { Disclosure, useAnalysisAction } from '../analysis/AnalysisAccess';
import { useConnection } from '../interactive/conversation';
import { stage, type Practice } from './model';
import { PracticeCard } from './PracticeCard';
import { focusPractice } from './sync';
import './practice.css';

type More = { row:Practice; automatic:boolean };

/** 已有练习只定位。新练习和一次性的续题分别由明确动作触发，绝不从挂载或恢复记录时调用模型。 */
export function usePractice(message:Message, drawing:boolean) {
  const { practice,book,held,ask,cases } = useConnection();
  const index = useSyncExternalStore(practice.subscribe,()=>practice.forMessage(message.id,message.revision ?? ''));
  const entries = index.entries;
  const latest = entries?.[0];
  const access = useAnalysisAction('practice');
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [preparing,paths] = useState(false);
  const [adding,setAdding] = useState(false);
  const [warning,report] = useState('');
  const [selected,choose] = useState('');
  const [stopped,markStopped] = useState(false);
  const [jump,locate] = useState(0);
  const available = !drawing && book.nodeId===message.nodeId && !!message.revision && !!access.target && !!ask && !held;
  const first = !latest && !index.error;
  const entry = entries?.find(item=>item.id===selected) ?? latest;
  const note = drawing ? '正在生成这条回答的图解，完成后可按新图出题。' : !index.ready ? '正在读取本机练习…' : !ask ? '请等当前回答结束。' :
    access.target?.note ?? '正在读取聊天模型…';
  const supplement = (access.target?.note ?? note)
    .replace('不发送作答记录','另带至多两个需复验的考点与出题方向，不发个人选项和成绩');
  useLayoutEffect(()=>{
    const box = host.current;
    if (!box || !jump) return;
    const show = box.querySelector<HTMLButtonElement>('[data-dock-reveal]');
    if (show) show.click();
    else {
      box.scrollIntoView({block:'nearest'});
      box.querySelector<HTMLElement>('.practice-card')?.focus({preventScroll:true});
    }
  },[jump]);
  const cancelExtra = useEvent(()=>{
    if (adding && access.running && !access.stopping) access.stop();
  });
  useEffect(()=>{
    if (!ask || held) cancelExtra();
  },[ask,held,cancelExtra]);

  const start = useEvent(async (more?:More) => {
    if (!available || !index.ready || access.running || !message.revision) return;
    if (more && (latest?.id!==more.row.id || entry?.id!==more.row.id || practice.read(entry).get().row!==more.row ||
        !(more.automatic ? more.row.canPreload : more.row.extendable))) return;
    const work = access.begin();
    if (!work) return;
    report('');
    paths(false);
    markStopped(false);
    setAdding(!!more);
    try {
      const row = await generatePractice(message.nodeId,{
        regionId:book.regionId,messageId:message.id,revision:message.revision,
        previousId:latest?.id,modelVersion:work.version,
        refill:more ? {count:more.row.items.length,revision:more.row.revision,automatic:more.automatic,scope:'focus_once'} : undefined,
      },work.signal,()=>paths(true));
      if (row.messageId!==message.id || row.sourceRevision!==message.revision) throw new Error('原回答已变动，请重新读取。');
      if (more) {
        if (row.id!==more.row.id) throw new Error('练习已经变动。');
        await practice.read(more.row).append(row);
        if (book.attached(message.id).length) void cases.load(row,true);
        return;
      }
      cases.back(message.id);
      practice.attach(row);
      if (book.attached(message.id).length) {
        void cases.load(row);
        void book.load();
      }
      if (!anchor.current) return;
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
    } catch (error) {
      if (!anchor.current) return;
      const code = error instanceof ApiError ? error.code ?? '' : '';
      if (code==='operation_cancelled') markStopped(!more);
      else report(errorText(error,'没有生成完整的练习，请重试。'));
      if (isLost(error) || ['practice_changed','operation_committed','stop_unconfirmed'].includes(code)) {
        void practice.load();
        if (more && !practice.read(more.row).get().error) void practice.read(more.row).load();
      }
    } finally { work.finish(); setAdding(false); }
  });
  const trigger = (!held || entry) && <>
    <button ref={anchor} className="text-button illustration-trigger" type="button"
      aria-describedby={first && !access.running ? id : undefined}
      title={entry && !access.running ? '查看这条回答的练习' : index.error ? '重新读取本机练习' : undefined}
      disabled={access.running ? access.stopping : first && (!available || !index.ready)}
      onClick={()=>{
        if (access.running) access.stop();
        else if (entry) { focusPractice(entry.nodeId,entry.id); locate(n=>n+1); }
        else if (index.error) void practice.load();
        else void start();
      }}>{access.running ? access.stopping ? '正在停止…' : adding ? '停止补题':'停止生题' : entry ? '查看练习' : index.error ? '重读练习' : '生题'}</button>
    {first && !access.running && <span role="tooltip" id={id} className="illustration-cost">{note}</span>}
  </>;
  const feedback = access.running
    ? <div className="answer-scene-progress">
        <span role="status">{access.stopping ? '正在停止…' : preparing ? '正在准备图解路径…' :
          adding ? '正在准备新例子，当前题可以继续。' : '正在根据这轮问答准备练习和解析…'}</span>
        {adding ? <span className="practice-muted">{supplement}</span> : <Disclosure target={access.target} id={id} />}
      </div>
    : (warning || stopped) && <div className="answer-scene-error" role={stopped?'status':'alert'}>
        {warning || '已停止生题。'}
        <button type="button" className="text-button" onClick={()=>{report('');markStopped(false);}}>收起</button>
      </div>;
  const enabled = available && !index.error && !access.running;
  const content = entry && entries && <div className="practice-origin" ref={host}>
    <PracticeCard book={practice} entries={entries} active={entry} select={choose}
      frozen={held} next={enabled ? ()=>start() : undefined} refill={enabled ? (row,automatic)=>start({row,automatic}) : undefined}
      status={feedback} stop={access.running && !access.stopping ? access.stop : undefined}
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
  const hint = first && !access.running && !held ? note : undefined;
  return { trigger, hint, running:access.running,status:entry ? null : feedback,content,linked,hasPractice:!!entry };
}
