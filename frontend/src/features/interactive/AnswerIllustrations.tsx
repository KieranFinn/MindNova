import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { onPhone } from '../../shared/shell';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import { errorText } from '../../shared/api/core';
import { drawWebDiagram, readWebDiagram, type IllustrationRun, type WebDiagram } from '../../shared/api/figures';
import { CopyButton } from '../../shared/CopyButton';
import type { Message } from '../../shared/types';
import { TaskElapsed, useBackgroundAction } from '../analysis/BackgroundTasks';
import { usePractice } from '../practice/usePractice';
import { useConnection } from './conversation';
import { HtmlPreview } from './html/HtmlPreview';
import './answerIllustrations.css';

function SavedStudio({row, recent}:{row:IllustrationRun; recent?:WebDiagram}) {
  const {book,ask} = useConnection();
  const [loaded,setLoaded]=useState<WebDiagram>();
  const [error,warn]=useState('');
  const [retry,bump]=useState(0);
  const holder=useRef<HTMLDivElement>(null);
  useEffect(()=>{book.attach(row.id,holder.current);return ()=>book.attach(row.id,null);},[book,row.id]);
  const page = recent?.id===row.id ? recent : loaded;
  useEffect(()=>{
    if (page || !holder.current) return;
    const op=new AbortController();
    const observer=new IntersectionObserver(entries=>{
      if (!entries.some(e=>e.isIntersecting)) return;
      observer.disconnect();
      void readWebDiagram(book.nodeId,book.regionId,row.id,op.signal).then(data=>{
        if (data.id!==row.id || data.revision!==row.revision || data.messageId!==row.messageId || data.nodeId!==book.nodeId)
          throw Error('图解对应的回答已变化。');
        if (!op.signal.aborted) setLoaded(data);
      }).catch(cause=>{ if (!op.signal.aborted) warn(errorText(cause,'暂时无法打开图解。')); });
    },{rootMargin:'500px'});
    observer.observe(holder.current);
    return ()=>{op.abort();observer.disconnect();};
  },[book,page,row,retry]);
  return <div ref={holder} className="studio-page" data-studio-message={row.messageId}>
    {page ? <ErrorBoundary fallback={<pre>{page.html}</pre>}>
      <HtmlPreview source={page.html} title="交互图解" studio themed lesson={{row,region:book.regionId,ask}} />
      <details className="studio-stats"><summary>生成详情</summary>
        {row.model} · {(row.totalMs/1000).toFixed(2)} 秒 · {row.firstMs==null?null:`首段 ${(row.firstMs/1000).toFixed(2)} 秒 · `} {row.tokens==null?'未返回用量':row.tokens+' Token'} · 输出 {row.outputBytes} B
      </details>
    </ErrorBoundary> : error ? <div role="alert">{error}
      <button type="button" className="text-button" onClick={()=>{warn('');bump(n=>n+1);}}>重新读取</button>
    </div> : '正在读取图解…'}
  </div>;
}

interface Props { message:Message; article:RefObject<HTMLElement>; children:ReactNode }
export function AnswerIllustrations({message,article,children}:Props) {
  const {book,held,ask}=useConnection();
  const state=useSyncExternalStore(book.subscribe,()=>book.get(message.id));
  const [latest,setLatest]=useState<WebDiagram>();
  const action=useBackgroundAction('studioDiagram',{nodeId:message.nodeId,regionId:book.regionId,
    messageId:message.id,revision:message.revision},()=>void book.load());
  const practice=usePractice(message,action.running);
  const tip=useId();
  const saved=state && typeof state!=='string' ? state : undefined;
  const row=[latest,saved].find(r=>r && r.revision===message.revision && r.nodeId===book.nodeId);
  const show=()=>article.current?.querySelector('.studio-page')?.scrollIntoView({block:'start'});
  async function draw() {
    if (row) { show(); return; }
    if (typeof state==='string') { void book.load(); return; }
    if (!message.revision || state===null || !ask || held || action.running || practice.running) return;
    const task=action.begin('正在生成图解…');
    if (!task) return;
    try {
      const result=await drawWebDiagram(book.nodeId,{regionId:book.regionId,messageId:message.id,
        revision:message.revision,modelVersion:task.version},task.signal);
      setLatest(result);
    } catch (error) { task.fail(error,'图解暂时无法生成。'); }
    finally { task.finish(); void book.load(); }
  }
  return <>
    <div className="message-actions illustration-actions">
      {children}
      {action.running ? <button type="button" className="text-button" disabled={action.stopping}
        onClick={action.waiting?action.check:action.stop}>{action.waiting?'核对图解回执':'停止图解'}</button> :
        (row||!held) && <button type="button" className="text-button illustration-trigger" aria-describedby={onPhone ? undefined : tip}
          disabled={!row && (state===null || !ask || practice.running || !action.target || !message.revision)}
          onClick={()=>void draw()}>{!row&&typeof state==='string'?'重读图解':'图解'}</button>}
      {!onPhone && <span className="illustration-cost" role="tooltip" id={tip}>{row?'定位到这条回答的图解':action.target?.note}</span>}
      {practice.trigger}
      <CopyButton text={()=>message.content}/>
    </div>
    {practice.status}
    {action.running ? <div className="answer-scene-progress"><span role="status">{action.stopping?'正在停止…':action.phase}</span>
      {!action.waiting && <TaskElapsed startedAt={action.startedAt}/>}</div> :
      !row && (action.error||action.cancelled) && <div className="answer-scene-error" role={action.cancelled?'status':'alert'}>{action.error||'已停止'}
        <button className="text-button" type="button" onClick={action.clear}>收起</button></div>}
    {row && <SavedStudio key={row.id} row={row} recent={latest}/>}
    {practice.content}
  </>;
}
