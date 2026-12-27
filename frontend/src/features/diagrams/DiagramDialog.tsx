import { useEffect, useRef, useState } from 'react';
import { ApiError, errorText, generateDiagram, listDiagrams, previewDiagrams } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import { clockTime, dayLabel } from '../../shared/time';
import type {
  Diagram, DiagramCandidate, DiagramKind, DiagramMode, DiagramPreview, DiagramScope, DiagramSelection, Message,
} from '../../shared/types';
import { DiagramOptions, MessagePicker } from './DiagramOptions';
import { DiagramReader } from './DiagramReader';
import { diagramLabels, messageLabel } from './presentation';

interface Props {
  nodeId: string;
  messages: Message[];
  selection?: DiagramSelection;
  readOnly: boolean;
  onClose: () => void;
  onNavigate: (nodeId: string, messageId: string, quote?: string) => void;
}

type Screen =
  | { page: 'candidates' | 'messages' | 'saved' }
  | { page: 'confirm'; item: DiagramCandidate; type: DiagramKind; draft: DiagramPreview; original?: Diagram }
  | { page: 'read'; diagram: Diagram; item?: DiagramCandidate };

export function DiagramDialog({ nodeId, messages, readOnly, selection, onClose, onNavigate }: Props) {
  const [screen, setScreen] = useState<Screen>({ page: readOnly ? 'saved' : 'candidates' });
  const [scope, setScope] = useState<DiagramScope>(selection ? { selection } : {});
  const [preview, setPreview] = useState<DiagramPreview>();
  const [issue, setIssue] = useState('');
  const [saved, setSaved] = useState<Diagram[]>();
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController>();

  useEffect(() => {
    if (readOnly) return;
    const request = new AbortController();
    setPreview(undefined);
    setIssue('');
    if ('selection' in scope && Array.from(scope.selection.text).length > 4800) {
      setIssue('选中的原文超过 4800 字，请缩短选择范围。');
      return;
    }
    void previewDiagrams(nodeId, scope, request.signal).then((value) => {
      if (!request.signal.aborted) setPreview(value);
    }, (cause: unknown) => {
      if (!request.signal.aborted) setIssue(errorText(cause, '没能读取候选，请重新查找'));
    });
    return () => request.abort();
  }, [nodeId, scope, readOnly]);

  useEffect(() => {
    const request = new AbortController();
    setReadError('');
    void listDiagrams(nodeId, request.signal).then((items) => {
      if (!request.signal.aborted) {
        // 本地绘制可能早于读取完成。保留此次生成的结果，按编号去重。
        setSaved((recent) => Array.from(new Map([...(recent ?? []), ...items].map((item) => [item.id, item])).values()));
      }
    }, (cause: unknown) => {
      if (!request.signal.aborted) setReadError(errorText(cause, '没能读取已保存的图示'));
    });
    return () => request.abort();
  }, [nodeId, refresh]);

  useEffect(() => () => running.current?.abort(), []);

  const back = () => setScreen({ page: 'candidates' });
  const update = (range: DiagramScope) => {
    setScope(range);
    back();
  };
  const choose = (item: DiagramCandidate, type = item.type) => {
    if (!preview) return;
    setError('');
    setScreen({ page: 'confirm', item, type, draft: preview });
  };
  const reopen = async (original: Diagram) => {
    if (running.current || readOnly) return;
    const task = new AbortController();
    running.current = task;
    setBusy(true);
    setError('');
    try {
      const draft = await previewDiagrams(nodeId, { diagramId: original.id }, task.signal);
      if (!draft.items.length) throw new Error('原来的内容不够作图，请重新选择消息。');
      setScreen({ page: 'confirm', item: draft.items[0], type: original.spec.type, draft, original });
    } catch (cause) {
      if (!task.signal.aborted) setError(errorText(cause, '没能读取原图出处'));
    } finally {
      running.current = undefined;
      setBusy(false);
    }
  };
  const generate = async (type: DiagramKind, mode: DiagramMode) => {
    if (screen.page !== 'confirm' || readOnly || running.current) return;
    const { item, draft, original } = screen;
    const task = new AbortController();
    running.current = task;
    setError('');
    setBusy(true);
    try {
      const diagram = await generateDiagram(nodeId, {
        draftId: draft.draftId, candidateId: item.id, type, mode,
      }, task.signal);
      setSaved((items) => [diagram, ...(items ?? []).filter((row) => row.id !== diagram.id)]);
      setScreen({ page: 'read', diagram, item: original ? undefined : item });
    } catch (cause) {
      setError(cause instanceof ApiError && cause.code === 'operation_cancelled'
        ? '已停止绘制' : errorText(cause, '没能生成图示，请稍后再试'));
    } finally {
      running.current = undefined;
      setBusy(false);
    }
  };
  const collection = () => { setError(''); setScreen({ page: 'saved' }); };
  const { page } = screen;
  const start = page === 'candidates' || page === 'saved';
  return (
    <Modal title="图示" wide busy={busy} onClose={onClose}>
      <div className="diagram-stack">
        {readOnly && <p className="muted">当前仅可查看和导出此前保存的图示。</p>}
        {start && !readOnly && (
          <div className="diagram-controls">
            <div className="diagram-tabs" role="group" aria-label="图示列表">
              <button type="button" aria-pressed={page === 'candidates'} onClick={back}>从对话查找</button>
              <button type="button" aria-pressed={page === 'saved'} onClick={collection}>
                已保存{saved ? ` · ${saved.length}` : ''}
              </button>
            </div>
            {page === 'candidates' && (
              <button type="button" className="text-button" onClick={() => setScreen({ page: 'messages' })}>选择消息</button>
            )}
          </div>
        )}
        {page === 'messages' && (
          <MessagePicker messages={messages} onApply={(messageIds) => update({ messageIds })} onCancel={back} />
        )}
        {page === 'candidates' && (
          <>
            {'selection' in scope || scope.messageIds ? (
              <div className="diagram-controls">
                <span className="muted">{'selection' in scope ? '仅查找所选文字' : `仅查找选中的 ${scope.messageIds?.length} 条消息`}</span>
                <button type="button" className="text-button" onClick={() => update({})}>查看全部候选</button>
              </div>
            ) : <Hint id="diagrams.preview" className="muted">根据本节点的完整问答在本地查找。选一个提议，确认范围和图种后再生成。</Hint>}
            {issue ? (
              <div className="inline-error" role="alert">
                <span>{issue}</span>
                <button type="button" onClick={() => update({ ...scope })}>重新查找</button>
              </div>
            ) : !preview ? <Thinking late label="正在查找…" /> : preview.items.length ? (
              <div className="diagram-list" aria-label="候选图示">
                {preview.items.map((item) => (
                  <button type="button" key={item.id} className="diagram-option" onClick={() => choose(item)}>
                    <span className="diagram-name"><span>{diagramLabels[item.type]}</span><strong>{item.title}</strong></span>
                    <span>{item.description}</span>
                    <span className="muted">{item.sources.map(messageLabel).join('、')}</span>
                  </button>
                ))}
              </div>
            ) : <p className="empty-panel">材料还不够。请选择一段包含步骤、对照或联系的完整回答。</p>}
            {preview && <button type="button" className="text-button diagram-refresh" onClick={() => update({ ...scope })}>重新查找</button>}
          </>
        )}
        {page === 'saved' && (
          <>
            {readError && (
              <div className="inline-error" role="alert">
                <span>{readError}</span>
                <button type="button" onClick={() => setRefresh((value) => value + 1)}>重试</button>
              </div>
            )}
            {!saved && !readError && <Thinking late label="正在读取图示…" />}
            {saved?.length === 0 && <p className="empty-panel">这个节点还没有保存过图示。</p>}
            <div className="diagram-list">
              {saved?.map((item) => (
                <button type="button" key={item.id} className="diagram-option" onClick={() => setScreen({ page: 'read', diagram: item })}>
                  <span className="diagram-name"><span>{diagramLabels[item.spec.type]}</span><strong>{item.spec.title}</strong></span>
                  <span className="muted">{dayLabel(item.createdAt)} {clockTime(item.createdAt)} · {item.spec.items.length} 项</span>
                </button>
              ))}
            </div>
          </>
        )}
        {screen.page === 'confirm' && (
          <DiagramOptions candidate={screen.item} profile={screen.draft.model} initial={screen.type} busy={busy} error={error}
            onCancel={() => {
              setError('');
              if (screen.original) setScreen({ page: 'read', diagram: screen.original });
              else back();
            }}
            onStop={() => running.current?.abort()} onGenerate={(type, mode) => void generate(type, mode)} />
        )}
        {screen.page === 'read' && (
          <>
            <div className="diagram-controls">
              <button className="text-button" type="button" disabled={busy} onClick={screen.item ? back : collection}>
                ‹ {screen.item ? '返回候选' : '返回已保存'}
              </button>
              {!readOnly && screen.diagram.sources.every((item) => item.available) && (
                <button type="button" className="text-button" disabled={busy}
                  onClick={() => screen.item ? choose(screen.item, screen.diagram.spec.type) : void reopen(screen.diagram)}>
                  {busy ? '核对出处…' : '另选图种'}
                </button>
              )}
            </div>
            {error && <p className="error-text" role="alert">{error}</p>}
            <DiagramReader diagram={screen.diagram} messages={messages}
              onOpen={(id, msg, quote) => { onClose(); onNavigate(id, msg, quote); }} />
          </>
        )}
      </div>
    </Modal>
  );
}
