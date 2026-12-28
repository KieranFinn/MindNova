import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CaseViews, useCaseView, type Views } from '../practice/CaseViews';
import { HtmlContent } from './html/HtmlContent';
import { INLINE_SLOTS } from './slots';
import { Blocks, type Part } from './blocks';
import { Board } from './Board';
import { DockSurface, useDockItem } from './Dock';
import { useConnection } from './conversation';
import { History } from './History';
import type { FigureSession } from './library';
import { usePanel } from './visibility';
import { definition, visibleControls, type FigureRecord } from './state';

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
  const { error, known, virtual, entries } = useSyncExternalStore(book.subscribe, () => book.answer(messageId ?? ''));
  const session = complete && messageId && book.lookup(messageId, part.slot);
  if (session) return <Connected session={session} messageId={messageId || ''} slot={part.slot} virtual={virtual} />;
  if (streaming) return null;
  const pending = complete && !!messageId && !known && !error;
  if (!pending && !error && part.type!=='patch' && messageId && entries.some(item=>item.slot>=INLINE_SLOTS)) return null;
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

export function Connected({ session, messageId, slot, validAt, virtual, views }: {
  session: FigureSession; messageId: string; slot: number; validAt?: number; virtual: boolean; views?:Views;
}) {
  const [first] = useState(() => ({session,validAt}));
  const start = first.session===session ? first.validAt : undefined;
  const { book, held, locked, ask } = useConnection();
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
  const { choice,path,position,reuse } = useCaseView(session,messageId,slot,placement);
  useLayoutEffect(()=>{reveal(false);fail('');},[session,path]);
  const panel = usePanel(virtual, placement.pinned || placement.moving || history || !!teaching || exporting || !!error || !!value.error, record.spec.kind);
  const frozen = held || locked === record.id || !!restoring || !!teaching;
  const restorePending = retryAction === 'restore';
  const pause = () => book.pause(session);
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
      if (path) await exportFigure({...latest.record,spec:path.spec},path.get().state);
      else await exportFigure(latest.record,latest.state);
    } catch { fail('没有生成导出文件，请重试。'); }
    finally { busy(false); }
  };
  const status = teaching ? '' : restoring ? '正在恢复' : locked === record.id ? '正在追问' : writing ? '保存中' : dirty && !value.error ? '待保存' : '';
  return <figure className="conversation-figure" data-figure-id={record.id}
    ref={panel.ref} onPointerDownCapture={panel.touch} onFocusCapture={panel.touch}
    data-example={path?.row.id} data-version={record.version} data-revision={record.revision} data-slot={slot}>
    <DockSurface placement={placement}>
    {!panel.present ? <div className="figure-body" data-kind={record.spec.kind} data-in-view="false">
      <button type="button" className="figure-reserved" data-inputs={visibleControls(record.spec).length}
        style={panel.height ? { height: panel.height } : undefined} onClick={panel.touch}>
        {record.spec.title ?? definition(record.spec).title}
      </button>
    </div> : <Board placement={placement} framework={record.spec} spec={path?.spec ?? record.spec} state={position?.state ?? state}
      example={choice} reuse={reuse} session={session} validAt={start} prepaint={panel.prepaint} onChange={path?.change ?? session.change}
      frozen={frozen || restorePending}
      badge={<span>{choice ? '第 '+choice.order+' 题' : (status ? status + ' · ' : '') + badge(record, slot, messageId)}</span>}
      notice={<>
        <CaseViews source={session} messageId={messageId} choice={choice} views={views} />
        {position?.failed && path && <div className="error-text" role="alert">这道题的讲解进度还没保存。
          <button type="button" className="text-button" onClick={path.flush}>重试保存</button>
        </div>}
        {error && <div className="error-text" role="alert">{error}
          <button type="button" className="text-button" onClick={()=>fail('')}>收起</button>
        </div>}
      </>}
      actions={<>
        <div className="figure-actions">
          {!path && ask && !frozen && <button type="button" disabled={conflict || !!retryAction} className="figure-ask" onClick={() => {
            pause();
            ask(session);
          }}>问这张图</button>}
          {!path && !frozen && <button type="button" disabled={writing || conflict || !!retryAction} onClick={save}>保存版本</button>}
          {!path && <button type="button" ref={historyButton} disabled={restoring} onClick={() => { pause(); reveal(!history); }} aria-expanded={history}>版本对比</button>}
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
        {!path && history && <History session={session} value={value} frozen={frozen} dismiss={hideHistory} pause={pause} />}
      </>}
    />}
    </DockSurface>
  </figure>;
}
