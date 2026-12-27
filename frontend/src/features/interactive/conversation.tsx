import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FigureIntent, Message, SelectedReferences } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { FigureLibrary, type FigureSession } from './library';
import { definition } from './state';

type Connection = {
  book: FigureLibrary;
  locked?: string;
  held: boolean;
  ask?: (item: FigureSession) => void;
};

export const FigureContext = createContext<Connection | undefined>(undefined);
export function useConnection() {
  const connection = useContext(FigureContext);
  if (!connection) throw new Error('请在对话中打开交互图示。');
  return connection;
}

const noop = () => () => {};

interface Panel {
  nodeId: string;
  regionId: string;
  draft: string;
  messages: Message[];
  held: boolean;
  generating: boolean;
  locked?: string;
  references?: SelectedReferences;
  onSend: (intent: FigureIntent) => boolean;
}

/** 明确点选“问这张图”才带这一次的参数。同一窗口切换节点不能带走图示或待发送的操作。 */
export function useFigures({ nodeId, regionId, messages, held, generating, locked, draft, references, onSend }: Panel) {
  const book = useMemo(() => new FigureLibrary(nodeId, regionId), [nodeId, regionId]);
  const [attached, attach] = useState<FigureSession>();
  const [warning, warn] = useState('');
  const [focus, bump] = useState(0);
  const writing = useRef<{ book: FigureLibrary; item: FigureSession } | undefined>(undefined);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const active = !held && attached?.get().record.nodeId === nodeId ? attached : undefined;
  const record = useSyncExternalStore(active?.subscribe ?? noop, () => active?.get().record);
  const intent = useMemo<FigureIntent>(() => record
    ? { figures: 'auto', figure: { id: record.id, revision: record.revision } } : { figures: 'off' }, [record]);

  // 逐条生成的图解不改原文，即便回答没有围栏也要从本机读取对应的图。
  const latest = useMemo(() => messages.slice().reverse().find(m =>
    m.nodeId === nodeId && m.role === 'assistant' && m.status === 'completed'
  ), [nodeId, messages]);
  useEffect(() => {
    if (!latest) return;
    const known = new Map(messages.filter(m => m.nodeId === nodeId && m.role === 'assistant'
      && m.status === 'completed').map(m => [m.id, m.requestId]));
    void book.load(undefined, known);
  }, [book, latest]);
  useEffect(() => {
    window.addEventListener('pagehide', book.flush);
    window.addEventListener('beforeunload', book.warnBeforeClose);
    return () => {
      window.removeEventListener('pagehide', book.flush);
      window.removeEventListener('beforeunload', book.warnBeforeClose);
      book.close();
    };
  }, [book]);
  useEffect(() => { attach(undefined); warn(''); }, [book, held]);

  const ask = useEvent((item: FigureSession) => {
    if (generating || held || nodeId !== item.get().record.nodeId) return;
    warn('');
    attach(item);
    bump(n => n + 1);
    item.settle();
  });
  const connection = useMemo<Connection>(() => ({
    book, held, locked, ask: held || generating ? undefined : ask,
  }), [book, held, locked, ask, generating]);

  const stillCurrent = useEvent(() => ({ active, book, nodeId, draft, references, generating, held }));
  const send = useEvent(async () => {
    if (held || generating || !draft.trim()) return;
    if (!active) { onSend(intent); return; }
    if (writing.current?.book === book && writing.current.item === active) return;
    const ticket = { book, item: active };
    writing.current = ticket;
    warn('');
    try {
      book.pause(active);
      const saved = await active.flush();
      const now = stillCurrent();
      if (!alive.current || writing.current !== ticket || book !== now.book || active !== now.active
        || nodeId !== now.nodeId || now.generating || now.held) return;
      if (draft !== now.draft || references !== now.references) {
        warn('输入已经改变，请确认后重新发送。');
        return;
      }
      if (onSend({ figures: 'auto', figure: { id: saved.id, revision: saved.revision } })) attach(undefined);
    } catch {
      if (alive.current && writing.current === ticket && active === stillCurrent().active) warn('这张图的调整还没保存，请先核对图示，或取消附带。');
    } finally { if (writing.current === ticket) writing.current = undefined; }
  });

  const choice = record ? <div className="figure-attachment">
    <span>仅本轮附带「{record.spec.title ?? definition(record.spec).title}」的说明、选中部件、参数和进度</span>
    <button type="button" onClick={() => { writing.current = undefined; attach(undefined); warn(''); }} aria-label="取消附带图示">×</button>
    {warning && <span role="alert">{warning}</span>}
  </div> : null;
  return { connection, choice, intent, focus, send, attached: Boolean(record) };
}
