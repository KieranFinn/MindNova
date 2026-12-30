import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { ApiError, isLost } from '../../shared/api/core';
import { illustrateAnswer, teachFigure, type DiagramPhase } from '../../shared/api/figures';
import { CopyButton } from '../../shared/CopyButton';
import { onPhone } from '../../shared/shell';
import type { Message } from '../../shared/types';
import { Disclosure, PhoneUsage } from '../analysis/AnalysisAccess';
import { TaskElapsed, useBackgroundAction } from '../analysis/BackgroundTasks';
import { useConnection } from './conversation';
import { usePractice } from '../practice/usePractice';
import { Connected } from './InlineAnswer';
import { ANSWER_SLOT, INLINE_SLOTS } from './slots';
import { loadScene } from './renderers';
import './answerIllustrations.css';

const idle = () => () => {};

interface Props {
  message: Message;
  article: RefObject<HTMLElement>;
  children: ReactNode;
}

/** 用户主动点一次，服务端从锚点取材料。已有的图直接定位，不改回答原文或原先的证据位置。 */
export function AnswerIllustrations({ message, article, children }: Props) {
  const { book, held, ask, locked, cases } = useConnection();
  const { entries, known, virtual, error: loadError } = useSyncExternalStore(book.subscribe, () => book.answer(message.id));
  const focus = useSyncExternalStore(entries.length ? cases.subscribe : idle, () => cases.focus(message.id));
  const [chosen,setView] = useState<string>();
  const jump = useRef(false);
  const arrived = useRef<{ id: string; at: number }>();
  const legacy = entries.filter(({slot})=>slot>=INLINE_SLOTS && slot<ANSWER_SLOT);
  const group = entries.filter(({slot})=>slot>=ANSWER_SLOT);
  const current = entries.find(a=>a.session===focus?.active.source)
    ?? group.find(a=>a.session.get().record.id===chosen) ?? group[0] ?? legacy[legacy.length-1] ?? entries[0];
  const shown = current?.slot>=ANSWER_SLOT ? current : group[0];
  const [error, fail] = useState('');
  // 只订阅与这枚按钮相关的几种状态，连续播放不会让整条回答逐帧重绘。
  const session = current?.session;
  const kind = useSyncExternalStore(session?.subscribe ?? idle, () => {
    const value = session?.get();
    if (!value) return 'create';
    if (value.record.spec.walk) return 'ready';
    if (value.teaching || value.conflict || value.retryable || locked === value.record.id) return 'busy';
    return 'upgrade';
  });
  const access = useBackgroundAction(kind === 'upgrade' ? 'lesson' : 'diagram', {
    nodeId: message.nodeId, regionId: book.regionId, messageId: message.id, revision: message.revision,
  }, result => {
    if (result.status === 'cancelled') return;
    void book.load().then(() => { if (controls.current && practice.hasPractice) practice.linked(false); });
  });
  const stopped = access.cancelled;
  const practice = usePractice(message,access.running);
  const controls = useRef<HTMLDivElement>(null);
  const note = useId();
  const ready = !practice.running && kind !== 'busy' && known && !!ask && !!access.target && !!message.revision && book.nodeId === message.nodeId;
  const hint = practice.running ? '这组练习生成后，可根据题目绘制图解。' : !known ? '正在读取图解…' : !message.revision ? '请重新读取对话。'
    : !ask ? '请等当前回答结束。' : access.target?.note ?? '正在读取图解模型…';

  function locate(slot: number) {
    const target = article.current?.querySelector<HTMLElement>('figure[data-slot="' + slot + '"]');
    const reveal = target?.querySelector<HTMLButtonElement>('[data-dock-reveal]');
    if (reveal) { reveal.click(); return; }
    if (!target) return;
    const reading = onPhone && target.closest<HTMLElement>('.message-scroll');
    const stage = target.querySelector<HTMLElement>('.figure-stage');
    if (reading && stage) {
      const box = reading.getBoundingClientRect();
      const canvas = stage.getBoundingClientRect();
      const controls = target.querySelector('.figure-timeline')?.getBoundingClientRect();
      const start = target.getBoundingClientRect().top;
      const bottom = Math.max(canvas.bottom,controls?.bottom ?? 0);
      // 只在点击图解时定位。放不下完整标题时先让画布和播放键入屏。
      const top = Math.min(canvas.top, Math.max(start,bottom - box.height + 8));
      reading.scrollTop += top - box.top;
      reading.dispatchEvent(new Event('scroll'));
    } else target.scrollIntoView({ block: 'center' });
    target.querySelector<HTMLElement>('canvas[role=img], .figure-reserved')?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (jump.current && current) { jump.current = false; locate(current.slot); }
  }, [entries, kind]);

  async function trigger(rebuild=false) {
    if (!rebuild && current && (kind === 'ready' || kind === 'busy' || held)) { locate(current.slot); return; }
    if (loadError) { fail(''); void book.load(); return; }
    if (!ready || held || access.running || !message.revision) return;
    const initial = current ? '正在核对原图并编写讲解…' : '正在生成图解和讲解…';
    const task = access.begin(initial);
    if (!task) return;
    fail('');
    const setPhase = (phase: DiagramPhase) => task.progress(phase === 'review' ? initial : '正在本机校验图解和讲解…');
    // 新图趁生成期间预热较大的渲染器。补讲解时已经知道类型，二维图无需加载三维代码。
    void loadScene(session?.get().record.spec.kind ?? 'scene');
    try {
      if (session) {
        book.pause(session);
        await session.teach(saved => {
          if (task.signal.aborted) throw new ApiError('已停止。',409,'operation_cancelled');
          return teachFigure(saved, book.regionId, task.version, task.signal, setPhase, rebuild);
        });
      }
      const row = session ? session.get().record : await illustrateAnswer(message.nodeId, {
        regionId: book.regionId, messageId: message.id, revision: message.revision, modelVersion: task.version,
      }, task.signal, setPhase);
      if (!session && !row.spec.walk) throw new Error('图解缺少完整案例，请重新读取。');
      const here = controls.current;
      if (!here) return;
      const rect = here.getBoundingClientRect();
      const viewport = here.closest('.message-scroll')?.getBoundingClientRect();
      const focused = here.ownerDocument.activeElement;
      jump.current = !!viewport && rect.bottom > viewport.top && rect.top < viewport.bottom
        && (here.contains(focused) || focused === here.ownerDocument.body);
      const revealExample = jump.current;
      const prepareViews = async () => {
        await book.load();
        if (controls.current && practice.hasPractice) practice.linked(revealExample);
      };
      if (session && current) {
        void prepareViews();
        if (jump.current) { jump.current = false; locate(current.slot); }
        return;
      }
      if (jump.current) arrived.current = { id: row.id, at: performance.now() };
      if (!book.addIllustration(row, message.id, ANSWER_SLOT)) {
        jump.current = false;
        fail('图解已保存，正在重新读取。');
      }
      void prepareViews();
    } catch (cause) {
      task.fail(cause, '暂时无法生成图解，原回答仍在。');
      if (!controls.current) return;
      const code = cause instanceof ApiError && cause.code;
      if (isLost(cause) || code === 'illustration_changed' || code === 'operation_committed'
          || code === 'stop_unconfirmed') void book.load();
    } finally { task.finish(); }
  }

  const direct = (kind === 'create' || kind === 'upgrade') && !access.running && !held && !loadError;
  const sharedNote = onPhone && hint === practice.hint ? practice.notice?.id : undefined;
  return <>
    <div className="message-actions illustration-actions" ref={controls}>
      {children}
      {(current || !held) && !access.running && <button className="text-button illustration-trigger" type="button"
        title={direct ? undefined : current ? '查看这条回答的图解' : '重新读取图解'}
        aria-describedby={direct ? sharedNote ?? note : undefined} disabled={direct && !ready}
        onClick={()=>void trigger()}>图解</button>}
      {!onPhone && direct && <span role="tooltip" id={note} className="illustration-cost" data-repeated={hint === practice.hint}>{hint}</span>}
      {access.running && <button type="button" className="text-button" disabled={access.stopping}
        onClick={access.waiting ? access.check : access.stop}>{access.waiting ? '核对图解回执' : '停止图解'}</button>}
      {practice.trigger}
      <CopyButton text={() => message.content} />
      {onPhone && <PhoneUsage practice={practice.notice}
        picture={direct ? { id: note, hint, recipient: hint === access.target?.note ? access.target.recipient : undefined } : undefined} />}
    </div>
    {practice.status}
    {access.running && <div className="answer-scene-progress">
      <span role="status" className={access.waiting ? undefined : 'waiting'}>{access.stopping ? '正在停止…' : access.phase}</span>
      {!access.waiting && <TaskElapsed startedAt={access.startedAt} />}
      {!access.waiting && access.target && <Disclosure target={access.target} id={note} />}
    </div>}
    {!access.running && ((!current && loadError) || error || access.error || stopped) &&
      <div className="answer-scene-error" role={stopped ? 'status' : 'alert'}>
        {loadError || error || access.error || '已停止生成图解。'}
        {(error || access.error || stopped) && <button className="text-button" onClick={() => { fail(''); access.clear(); }}>收起</button>}
      </div>}
    {(legacy.length>0 || shown) && <div className="answer-illustrations">
      {legacy.map(({ slot, session }) =>
        <Connected key={session.get().record.id} messageId={message.id} slot={slot} session={session}
          validAt={arrived.current?.id === session.get().record.id ? arrived.current.at : undefined} virtual={virtual} />)}
      {shown && <Connected rebuild={shown.session===session && ready && !held && !access.running
        ? {run:()=>void trigger(true),hint:'按原问答重新生成，成功后替换当前图解。'+hint} : undefined}
        messageId={message.id} slot={shown.slot} session={shown.session}
        validAt={arrived.current?.id === shown.session.get().record.id ? arrived.current.at : undefined}
        virtual={virtual} views={{list:group.map(v=>v.session),change:next=>{
          book.pause(shown.session);
          setView(next.get().record.id);
        }}} />}
    </div>}
    {practice.content}
  </>;
}
