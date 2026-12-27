import { memo, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAnalysisAction } from '../analysis/AnalysisAccess';
import { teachFigure, type DiagramPhase } from '../../shared/api/figures';
import { ApiError, errorText, isLost } from '../../shared/api/core';
import { HtmlContent } from './html/HtmlContent';
import { Blocks, type Part } from './blocks';
import { Board } from './Board';
import { DockSurface, useDockItem } from './Dock';
import { useConnection } from './conversation';
import { History } from './History';
import type { FigureSession } from './library';
import { usePanel } from './visibility';
import { definition, visibleControls } from './state';
import type { FigureRecord } from './state';

type Props = { text: string; messageId?: string; requestId?: string | null; complete?: boolean; streaming?: boolean };

/** 先保留旧图的服务端锚点，再从正文识别页面。HTML 不占图示的槽位。 */
export const InlineAnswer = memo(function InlineAnswer(props: Props) {
  const { text, streaming, complete, messageId, requestId } = props;
  const source = requestId ?? messageId;
  const parser = useMemo(() => new Blocks(), [source]);
  const parts = useMemo(() => {
    if (!streaming && !/\x60{3,}[ \t]*mindnova/i.test(text)) return [{ type: 'text', text } as const];
    return parser.read(text, !!streaming);
  }, [parser, text, streaming]);
  return <>{parts.map((part, i) => part.type === 'text'
    ? <HtmlContent key={(source ?? '') + ':text-' + i} text={part.text} complete={complete} streaming={streaming} />
    : <Slot key={part.slot} part={part} messageId={messageId} complete={complete} streaming={streaming} />)}</>;
});

type Fragment = Exclude<Part, { type: 'text' }>;
const Slot = memo(function Slot({ part, messageId, complete, streaming }: Omit<Props, 'text'> & { part: Fragment }) {
  const { book } = useConnection();
  const { error, known, slots } = useSyncExternalStore(book.subscribe, book.get);
  const session = complete && messageId && book.lookup(messageId, part.slot);
  if (session) return <Connected session={session} messageId={messageId || ''} slot={part.slot} virtual={slots.size > 20} />;
  if (streaming) return null;
  const pending = complete && !!messageId && !known.has(messageId) && !error;
  if (!pending && !error && part.type!=='patch' && messageId && book.attached(messageId).some(item=>item.slot>=8)) return null;
  const note = !complete && !streaming ? '回答未完成，图示没有保存。'
    : pending ? part.type === 'patch' ? '正在核对这次参数调整…' : '正在准备图示…'
    : error ?? (part.type === 'patch' ? '这次调整没有应用，原图已保留。' : '旧版图已归档。可以点下方「图解」，根据当时的对话重新绘制。');
  return <div className={pending ? 'figure-pending' : 'figure-unavailable'}>
    <span>{note}</span>
    {complete && error && <button className="text-button" type="button" onClick={() => book.load()}>重试</button>}
  </div>;
});

function badge(record: FigureRecord, slot: number, messageId: string) {
  const birth = record.anchors.find(a => a.messageId === messageId && a.slot === slot);
  return birth && birth.version !== record.version ? '原版本 ' + birth.version + ' · 当前 ' + record.version : '版本 ' + record.version;
}

export function Connected({ session, messageId, slot, validAt, virtual }: {
  session: FigureSession; messageId: string; slot: number; validAt?: number; virtual: boolean;
}) {
  const [start] = useState(() => validAt);
  const { book, held, locked, ask } = useConnection();
  const access = useAnalysisAction('lesson');
  const [phase,setPhase] = useState<DiagramPhase>('review');
  const consent = useId();
  const [history, reveal] = useState(false);
  const historyButton = useRef<HTMLButtonElement>(null);
  const hideHistory = () => {
    reveal(false);
    const button = historyButton.current;
    if (!button) return;
    const { activeElement, body } = button.ownerDocument;
    // 等待恢复时可以在别处继续输入，回执不能抢走那里的光标或滚动位置。
    if (activeElement === body || button.closest('.figure-body')?.contains(activeElement)) {
      button.focus({ preventScroll: true });
    }
  };
  const [exporting, busy] = useState(false);
  const [error, fail] = useState('');
  const value = useSyncExternalStore(session.subscribe, session.get);
  const { record, state, writing, dirty, conflict, restoring, teaching, retryAction, retryVersion } = value;
  const placement = useDockItem(record.spec.title ?? definition(record.spec).title, 'figure');
  const panel = usePanel(virtual, placement.pinned || placement.moving || history || !!teaching || exporting || !!error || !!value.error, record.spec.kind);
  const frozen = held || locked === record.id || !!restoring || !!teaching;
  const restorePending = retryAction === 'restore';
  const pause = () => book.pause(session);
  const teach = async () => {
    if (!ask || frozen || conflict || retryAction || teaching) return;
    const job = access.begin();
    if (!job) return;
    pause();
    reveal(false);
    setPhase('review');
    fail('');
    try {
      await session.teach(saved=>{
        if (job.signal.aborted) throw new Error('已停止。');
        return teachFigure(saved,book.regionId,job.version,job.signal,setPhase);
      });
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : '';
      if (code !== 'operation_cancelled') fail(errorText(cause,'未能生成讲解，原图仍保留。'));
      if (isLost(cause) || code === 'illustration_changed' || code === 'stop_unconfirmed' || code === 'operation_committed') {
        void book.load();
      }
    } finally { job.finish(); }
  };
  const save = () => {
    pause();
    void session.save().catch(() => undefined);
  };
  const retry = async () => {
    pause();
    try {
      await session.retry();
      if (restorePending && history) hideHistory();
    } catch { /* 所有同图入口共享本次错误。 */ }
  };
  const download = async () => {
    pause();
    busy(true);
    fail('');
    try {
      const { exportFigure } = await import('./export');
      const latest = session.get();
      await exportFigure(latest.record, latest.state);
    } catch { fail('没有生成导出文件，请重试。'); }
    finally { busy(false); }
  };
  const status = teaching ? '' : restoring ? '正在恢复' : locked === record.id ? '正在追问' : writing ? '保存中' : dirty && !value.error ? '待保存' : '';
  return <figure className="conversation-figure" data-figure-id={record.id}
    ref={panel.ref} onPointerDownCapture={panel.touch} onFocusCapture={panel.touch}
    data-version={record.version} data-revision={record.revision} data-slot={slot}>
    <DockSurface placement={placement}>
    {!panel.present ? <div className="figure-body" data-kind={record.spec.kind} data-in-view="false">
      <button type="button" className="figure-reserved" data-inputs={visibleControls(record.spec).length}
        style={panel.height ? { height: panel.height } : undefined} onClick={panel.touch}>
        {record.spec.title ?? definition(record.spec).title}
      </button>
    </div> : <Board placement={placement} spec={record.spec} state={state} session={session} validAt={start} prepaint={panel.prepaint} onChange={session.change} frozen={frozen || restorePending}
      badge={<>
        <span>{(status ? status + ' · ' : '') + badge(record, slot, messageId)}</span>
        {access.running ? <button className="text-button lesson-generate" type="button"
          onClick={access.stop} disabled={access.stopping}>{access.stopping?'正在停止…':'停止讲解生成'}</button>
          : ask && !frozen && <span className="lesson-access">
            <button className="text-button lesson-generate" type="button" aria-describedby={consent}
              onClick={teach} disabled={conflict || !!retryAction || !access.target}>{record.spec.walk ? '重新讲解' : '生成讲解'}</button>
            <span id={consent} role="tooltip" className="lesson-cost">{access.target?.note ?? '正在读取聊天模型…'}</span>
          </span>}
      </>}
      notice={<>
        {access.running && <div role="status" className="lesson-status">
          <span>{access.stopping ? '正在停止…' : phase==='review' ? '1/2 · 正在核对原图与问答，检查逻辑和连接…'
            : phase==='corrected' ? '2/2 · 修正已通过结构检查，正在编写案例讲解…' : '2/2 · 已核对原图，正在编写案例讲解…'}</span>
          <div>{access.target?.note}</div>
        </div>}
        {error && <div className="error-text" role="alert">{error}
          <button type="button" className="text-button" onClick={()=>fail('')}>收起</button>
        </div>}
      </>}
      actions={<>
        <div className="figure-actions">
          {ask && !frozen && <button type="button" disabled={conflict || !!retryAction} className="figure-ask" onClick={() => {
            pause();
            ask(session);
          }}>问这张图</button>}
          {!frozen && <button type="button" disabled={writing || conflict || !!retryAction} onClick={save}>保存版本</button>}
          <button type="button" ref={historyButton} disabled={restoring} onClick={() => { pause(); reveal(!history); }} aria-expanded={history}>版本对比</button>
          <button type="button" disabled={exporting || restoring} onClick={download}>{exporting ? '生成中…' : '导出交互图'}</button>
        </div>
        {value.error && <div className="error-text" role="alert">{value.error}
          {!frozen && (conflict ? <button type="button" className="text-button" onClick={() => book.load(record.id)}>读取最新版</button>
            : <>
              <button type="button" className="text-button" onClick={retry}>
                {restorePending ? '重试恢复版本 ' + retryVersion : '重试保存'}
              </button>
              {retryAction && retryAction !== 'draft' && <button type="button" className="text-button" onClick={session.cancelRetry}>
                {restorePending ? '暂不恢复' : '暂不重试'}
              </button>}
            </>)}
        </div>}
        {history && <History session={session} value={value} frozen={frozen} dismiss={hideHistory} pause={pause} />}
      </>}
    />}
    </DockSurface>
  </figure>;
}
