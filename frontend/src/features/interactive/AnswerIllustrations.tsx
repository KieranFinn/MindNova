import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { ApiError, errorText, isLost } from '../../shared/api/core';
import { illustrateAnswer, type DiagramPhase } from '../../shared/api/figures';
import { CopyButton } from '../../shared/CopyButton';
import type { Message } from '../../shared/types';
import { Disclosure, useAnalysisAction } from '../analysis/AnalysisAccess';
import { useConnection } from './conversation';
import { Connected } from './InlineAnswer';
import { ANSWER_SLOT, INLINE_SLOTS } from './slots';
import { loadScene } from './renderers';
import './answerIllustrations.css';

interface Props {
  message: Message;
  article: RefObject<HTMLElement>;
  children: ReactNode;
}

function Elapsed() {
  const [seconds, tick] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => tick(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span aria-hidden="true" className="illustration-time">{seconds > 0 ? seconds + ' 秒' : ''}</span>;
}

/** 用户主动点一次，服务端从锚点取材料。已有的图直接定位，不改回答原文或原先的证据位置。 */
export function AnswerIllustrations({ message, article, children }: Props) {
  const { book, held, ask } = useConnection();
  const { slots, known, error: loadError } = useSyncExternalStore(book.subscribe, book.get);
  const jump = useRef(false);
  const arrived = useRef<{ id: string; at: number }>();
  const entries = book.attached(message.id);
  const added = entries.filter(item => item.slot >= INLINE_SLOTS);
  const current = added.find(item => item.slot === ANSWER_SLOT) ?? added[added.length - 1] ?? entries[0];
  const [error, fail] = useState('');
  const [phase,setPhase] = useState<DiagramPhase>('review');
  const [stopped, markStopped] = useState(false);
  const access = useAnalysisAction('diagram');
  const controls = useRef<HTMLDivElement>(null);
  const note = useId();
  const ready = known.has(message.id) && !!ask && !!access.target && !!message.revision && book.nodeId === message.nodeId;
  const hint = !known.has(message.id) ? '正在读取图解…' : !message.revision ? '请重新读取对话。'
    : !ask ? '请等当前回答结束。' : access.target?.note ?? '正在读取聊天模型…';

  function locate(slot: number) {
    const target = article.current?.querySelector<HTMLElement>('figure[data-slot="' + slot + '"]');
    const reveal = target?.querySelector<HTMLButtonElement>('[data-dock-reveal]');
    if (reveal) { reveal.click(); return; }
    target?.scrollIntoView({ block: 'center' });
    target?.querySelector<HTMLElement>('canvas[role=img], .figure-reserved')?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (jump.current && current) { jump.current = false; locate(current.slot); }
  }, [slots]);

  async function trigger() {
    if (current) { locate(current.slot); return; }
    if (loadError) { fail(''); void book.load(); return; }
    if (!ready || held || access.running || !message.revision) return;
    const task = access.begin();
    if (!task) return;
    fail('');
    markStopped(false);
    setPhase('review');
    // 只有明确点图解才预取通用渲染器。在模型思考期间完成，历史图仍使用同一缓存。
    void loadScene('scene').catch(() => undefined);
    try {
      const row = await illustrateAnswer(message.nodeId, {
        regionId: book.regionId, messageId: message.id, revision: message.revision, modelVersion: task.version,
      }, task.signal,setPhase);
      const here = controls.current;
      if (!here) return;
      const rect = here.getBoundingClientRect();
      const viewport = here.closest('.message-scroll')?.getBoundingClientRect();
      const focused = here.ownerDocument.activeElement;
      jump.current = !!viewport && rect.bottom > viewport.top && rect.top < viewport.bottom
        && (here.contains(focused) || focused === here.ownerDocument.body);
      if (jump.current) arrived.current = { id: row.id, at: performance.now() };
      if (!book.addIllustration(row, message.id, ANSWER_SLOT)) {
        jump.current = false;
        fail('图解已保存，正在重新读取。');
        void book.load();
      }
    } catch (cause) {
      if (!controls.current) return;
      const code = cause instanceof ApiError && cause.code;
      if (code === 'operation_cancelled') markStopped(true);
      else fail(errorText(cause, '暂时无法生成图解，原回答仍在。'));
      if (isLost(cause) || code === 'illustration_changed' || code === 'operation_committed'
          || code === 'stop_unconfirmed') void book.load();
    } finally { task.finish(); }
  }

  const direct = !current && !access.running && !held && !loadError;
  return <>
    <div className="message-actions illustration-actions" ref={controls}>
      {children}
      {(current || !held) && !access.running && <button className="text-button illustration-trigger" type="button"
        title={current ? '查看这条回答的图解' : loadError ? '重新读取图解' : undefined}
        aria-describedby={direct ? note : undefined} disabled={!current && !loadError && !ready}
        onClick={trigger}>图解</button>}
      {direct && <span role="tooltip" id={note} className="illustration-cost">{hint}</span>}
      {access.running && <button type="button" className="text-button" disabled={access.stopping}
        onClick={access.stop}>停止图解</button>}
      <CopyButton text={() => message.content} />
    </div>
    {access.running && <div className="answer-scene-progress">
      <span role="status">{access.stopping ? '正在停止…' : phase==='review' ? '1/2 · 正在绘图并核对逻辑…' : '2/2 · 正在用同一个案例逐步讲解…'}</span>
      <Elapsed />
      <Disclosure target={access.target} id={note} />
    </div>}
    {!current && !access.running && (loadError || error || stopped) &&
      <div className="answer-scene-error" role={stopped ? 'status' : 'alert'}>
        {loadError || error || '已停止生成图解。'}
        {(error || stopped) && <button className="text-button" onClick={() => { fail(''); markStopped(false); }}>收起</button>}
      </div>}
    {added.length > 0 && <div className="answer-illustrations">
      {added.map(({ slot, session }) =>
        <Connected key={session.get().record.id} messageId={message.id} slot={slot} session={session}
          validAt={arrived.current?.id === session.get().record.id ? arrived.current.at : undefined} virtual={slots.size > 20} />)}
    </div>}
  </>;
}
