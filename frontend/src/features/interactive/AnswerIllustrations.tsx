import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { ApiError, isLost } from '../../shared/api/core';
import { illustrateAnswer, teachFigure, type FigurePart } from '../../shared/api/figures';
import { onPhone } from '../../shared/shell';
import { CopyButton } from '../../shared/CopyButton';
import type { Message } from '../../shared/types';
import { TaskElapsed, useBackgroundAction } from '../analysis/BackgroundTasks';
import { useConnection } from './conversation';
import { usePractice } from '../practice/usePractice';
import { Connected, type Extra } from './InlineAnswer';
import { ANSWER_SLOT, INLINE_SLOTS } from './slots';
import { loadScene } from './renderers';
import './answerIllustrations.css';

const idle = () => () => {};
const working: Record<FigurePart, string> = {
  story: '正在补写讲解…', rebuild: '正在重建图解…', probes: '正在出预测题…', paths: '正在把练习对到图上…',
};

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
  const hint = practice.running ? '等待生题完成' : !known ? '正在读取图解…' : !message.revision ? '请重新读取对话。'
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

  /** 原来的位置还在眼前，新内容出来后才滚过去。 */
  function watching() {
    const here = controls.current;
    if (!here) return false;
    const rect = here.getBoundingClientRect(), focused = here.ownerDocument.activeElement;
    const viewport = here.closest('.message-scroll')?.getBoundingClientRect();
    return !!viewport && rect.bottom > viewport.top && rect.top < viewport.bottom
      && (here.contains(focused) || focused === here.ownerDocument.body);
  }

  async function trigger(part?: FigurePart) {
    if (!part && current) { locate(current.slot); return; }
    if (loadError) { fail(''); void book.load(); return; }
    if (!ready || held || access.running || !message.revision) return;
    const task = access.begin(part ? working[part] : '正在画图…');
    if (!task) return;
    fail('');
    let shownEarly = false;
    const drawn = () => {
      task.progress('图已画好，正在写讲解…');
      shownEarly = true;
      jump.current = watching();
      void book.load();
    };
    // 新图趁生成期间预热较大的渲染器。补讲解时已经知道类型，二维图无需加载三维代码。
    void loadScene(session?.get().record.spec.kind ?? 'scene');
    try {
      if (session && part === 'paths') {
        await teachFigure(await session.flush(), book.regionId, task.version, task.signal, part);
        if (controls.current) practice.linked(true);
        return;
      }
      if (session) {
        book.pause(session);
        await session.teach(saved => {
          if (task.signal.aborted) throw new ApiError('已停止。',409,'operation_cancelled');
          return teachFigure(saved, book.regionId, task.version, task.signal, part);
        });
      }
      const row = session ? session.get().record : await illustrateAnswer(message.nodeId, {
        regionId: book.regionId, messageId: message.id, revision: message.revision, modelVersion: task.version,
      }, task.signal, drawn);
      if (!controls.current) return;
      // 图已经提前显示过，补上讲解时留在原处，不再把页面拉回来。
      jump.current = !shownEarly && watching();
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

  const direct = kind === 'create' && !access.running && !held && !loadError;
  const spec = session?.get().record.spec;
  const open = !!spec && shown?.session === session && ready && !access.running && !held;
  const skipped = spec?.walk?.skipped ?? 0;
  const lacking = spec && (!spec.walk || skipped >= spec.walk.steps.length || !!spec.logic && skipped >= spec.logic.rules.length);
  const extras: Extra[] = [];
  const offer = (part: FigurePart, label: string, text: string) =>
    extras.push({ label, hint: onPhone ? '' : text + hint, run: () => void trigger(part) });
  if (open) {
    if (!spec.logic && spec.walk) offer('rebuild', '重建动态图解', '按原问答重新生成，成功后替换当前图解。');
    if (spec.logic && !spec.logic.trace && !spec.logic.probes?.length) offer('probes', '出预测题', '按这张图的规则出一两道先猜再验证的题。');
    if (spec.walk && !spec.logic && practice.hasPractice && !practice.hasLinks) offer('paths', '关联练习题', '把这条回答已有的练习对到图上。');
  }
  return <>
    <div className="message-actions illustration-actions" ref={controls}>
      {children}
      {(current || !held) && !access.running && <button className="text-button illustration-trigger" type="button"
        title={direct ? undefined : current ? '查看这条回答的图解' : '重新读取图解'}
        aria-describedby={!onPhone && direct ? note : undefined} disabled={direct && !ready}
        onClick={()=>void trigger()}>图解</button>}
      {!onPhone && direct && <span role="tooltip" id={note} className="illustration-cost">{hint}</span>}
      {access.running && <button type="button" className="text-button" disabled={access.stopping}
        onClick={access.waiting ? access.check : access.stop}>{access.waiting ? '核对图解回执' : '停止图解'}</button>}
      {practice.trigger}
      <CopyButton text={() => message.content} />
    </div>
    {practice.status}
    {access.running && <div className="answer-scene-progress">
      <span role="status" className={access.waiting ? undefined : 'waiting'}>{access.stopping ? '正在停止…' : access.phase}</span>
      {!access.waiting && <TaskElapsed startedAt={access.startedAt} />}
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
      {shown && <Connected extras={extras}
        messageId={message.id} slot={shown.slot} session={shown.session}
        validAt={arrived.current?.id === shown.session.get().record.id ? arrived.current.at : undefined}
        virtual={virtual} views={{list:group.map(v=>v.session),change:next=>{
          book.pause(shown.session);
          setView(next.get().record.id);
        }}} />}
      {open && (lacking || skipped > 0) && <div className="figure-story-missing" role="status">
        <button type="button" className="text-button" title={onPhone ? undefined : hint} onClick={() => void trigger('story')}>
          {lacking ? '讲解没写好，点此补写' : '有 ' + skipped + ' 步讲解没写好，点此补写'}</button>
      </div>}
    </div>}
    {practice.content}
  </>;
}
