import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Hint } from '../../shared/Hint';
import { Linger } from '../../shared/Linger';
import { useEvent } from '../../shared/useEvent';
import { FigureContext, useFigures } from '../interactive/conversation';
import type { DiagramSelection, FigureIntent } from '../../shared/types';
import { DiagramDialog } from '../diagrams/DiagramDialog';
import type { Anchor, ConversationNode, Message, SelectedReferences, StreamState } from '../../shared/types';
import { Thinking } from '../../shared/Thinking';
import { ancestorPath } from '../graph/layout';
import { HeldBar, MergeCard, type MergeSide } from '../merge/MergeCard';
import { Composer } from './Composer';
import { ContextBar } from './ContextBar';
import { MessageList, type Highlight } from './MessageList';
import { PathDialog, PathTrail } from './PathTrail';
import type { MessageActions } from './MessageItem';
import { useEstimate } from './useEstimate';

const SETTINGS_ERRORS = new Set(['llm_not_configured', 'llm_auth_failed', 'llm_no_balance', 'llm_model_not_found', 'profiles_changed']);

interface ConversationPanelProps extends MessageActions {
  node: ConversationNode;
  nodes: Record<string, ConversationNode>;
  messages: Message[];
  stream?: StreamState;
  loading: boolean;
  loadError?: string;
  draft: string;
  highlight: Highlight | null;
  offline: boolean;
  modelWait?: ReactNode;
  summaryNote?: string;
  focusRequest: number;
  onOpenRegions: () => void;
  onOpenTools: () => void;
  onOpenSettings: () => void;
  onConfirmVirtual: (node: ConversationNode) => void;
  onNavigate: (nodeId: string, messageId?: string, quote?: string) => void;
  onDraft: (value: string) => void;
  onSend: (intent: FigureIntent) => boolean;
  onCancel: () => void;
  onRetryLast: () => void;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
  onBranchText: (anchor: Anchor, text: string) => void;
  /** 打开的是灵感胶囊；regionName 是现在打开的区域，可以直接放进去。 */
  capsule?: { regionName?: string; onAdopt: () => void; trigger: (intent: FigureIntent) => ReactNode; selected?: SelectedReferences };
  returnAction?: ReactNode;
  /** 这个节点和融合有关时才有。 */
  merge?: MergeSide;
}

export function ConversationPanel(props: ConversationPanelProps) {
  const { node, nodes, stream, capsule, merge, onNavigate } = props;
  const held = merge?.kind === 'held';
  const figures = useFigures({
    nodeId: node.id, regionId: node.regionId, messages: props.messages, held, draft: props.draft, onSend: props.onSend,
    generating: stream?.status === 'generating', references: capsule?.selected,
    locked: stream?.status === 'generating' ? stream.figureIntent?.figure?.id : undefined,
  });
  const referenceControl = capsule?.trigger(figures.intent);
  const [diagram, setDiagram] = useState<{ id: string; selection?: DiagramSelection }>();
  const [showingPath, setShowingPath] = useState(false);
  useEffect(() => { setDiagram(undefined); setShowingPath(false); }, [node.id]);
  const showDiagram = useEvent((selection?: DiagramSelection) => setDiagram({ id: node.id, selection }));
  const showTool = !node.virtual && !capsule && merge?.kind !== 'writing' && !props.loading && !props.loadError;
  const readOnly = held || stream?.status === 'generating';
  const path = useMemo(() => (nodes[node.id] ? ancestorPath(nodes, node.id) : [node]), [node, nodes]);
  const parent = node.parentId ? nodes[node.parentId] : undefined;
  // 从上级的哪句回答分出来的；抽象归拢的没有
  const through = node.sources.find((source) => source.sourceId === node.parentId)?.through;
  // 延伸时参考的那个；它的对话这里看不到，只说明有关
  const reference = nodes[node.sources.find((source) => source.kind === 'related')?.sourceId ?? ''];
  const answered = node.virtual && props.messages.some((item) => item.role === 'assistant' && item.status === 'completed');
  const answering = stream?.status === 'generating' || props.messages.some(item => item.status === 'generating');
  const exploring = node.virtual && !props.loading && !props.loadError && !answering;
  // 问题已随图谱到达。新方向点开就能补全，无须等消息清单。发送、确认仍等最新对话。
  const suggest = node.virtual && !node.rounds && !answered && !answering;

  return (
    <main className="conversation-panel">
      <header className="conversation-header">
        <button className="icon-button regions-button" onClick={props.onOpenRegions} aria-label="打开区域栏">区域</button>
        <div className="conversation-title">
          <PathTrail path={path} onChoose={onNavigate} onOpen={() => setShowingPath(true)} />
          <span className="depth-label">
            {node.virtual && (answered ? '待确认 · ' : '待探索 · ')}
            {merge?.kind === 'writing' ? '正在融合' : capsule ? '灵感胶囊' : node.depth ? `第 ${node.depth} 层分支` : node.mergeId ? '由融合而来' : '起点'} · {node.rounds ? `${node.rounds} 轮对话` : '还没有对话'}
          </span>
        </div>
        {props.returnAction}
        <button className="icon-button tools-button" onClick={props.onOpenTools} aria-label="打开探索工具">探索</button>
      </header>

      <Linger>
        {showingPath && (
          <PathDialog path={path} onClose={() => setShowingPath(false)} onChoose={id => {
            setShowingPath(false);
            if (id !== node.id) onNavigate(id);
          }} />
        )}
      </Linger>

      {capsule && (
        <div className="source-banner">
          <span>
            临时对话，不属于任何区域。
            <Hint id="capsule.keep" inline>{capsule.regionName ? '想留下，就拖进区域。' : '想留下，先建一个区域，再拖进去。'}</Hint>
          </span>
          {stream?.status === 'generating' && stream.referenceIds?.length
            ? <span>本轮参考研究区域，答完可收纳</span>
            : capsule.regionName && <button onClick={capsule.onAdopt}>放进「{capsule.regionName}」→</button>}
        </div>
      )}
      {parent && through && (
        <div className="source-banner">
          <span>来源：{parent.title} 的回答</span>
          {reference && <button onClick={() => onNavigate(reference.id)}>参考了「{reference.title}」↗</button>}
          <button onClick={() => onNavigate(parent.id, through)}>回到来源回答 ↑</button>
        </div>
      )}
      {parent && !node.virtual && !through && !node.legacyUnanchored && (
        <div className="source-banner">
          <span>这里的对话与上层主题相互独立。</span>
          <button onClick={() => onNavigate(parent.id)}>回到上层 ↑</button>
        </div>
      )}
      {node.legacyUnanchored && (
        <div className="warning-banner">这是旧版没有记录分叉位置的节点。可以正常对话，但不会去猜它该继承父节点的哪些内容。</div>
      )}

      {merge?.kind === 'writing' ? (
        <div className="merge-writing">
          <Thinking label={`正在把挑好的 ${merge.count} 条写成一段开头…`} />
          <button className="button secondary" onClick={merge.onStop}>停止</button>
        </div>
      ) : <FigureContext.Provider value={figures.connection}><MessageList
        node={node}
        messages={props.messages}
        stream={stream}
        loading={props.loading}
        loadError={props.loadError}
        highlight={props.highlight}
        onRetryLoad={props.onRetryLoad}
        onQuote={props.onQuote}
        onBranchText={props.onBranchText}
        onDiagram={showTool && !readOnly ? showDiagram : undefined}
        canBranch={!node.virtual && !capsule && !held}
        readOnly={held}
        opening={merge?.kind === 'born' && merge.merge && <MergeCard {...merge} merge={merge.merge} />}
        onBranch={props.onBranch}
        onAsk={props.onAsk}
        onKnowledge={held ? undefined : props.onKnowledge}
        onRetry={props.onRetry}
      /></FigureContext.Provider>}
      {exploring && answered && parent && (
        <ConfirmLink key={node.id} parentTitle={parent.title} onConfirm={() => props.onConfirmVirtual(node)} />
      )}
      {held && <HeldBar {...merge} />}
      {!held && merge?.kind !== 'writing' && !props.loading && (
        <Load key={`load-${node.id}`} nodeId={node.id} question={props.draft} messages={props.messages}
          picked={capsule?.selected} intent={figures.intent} onNavigate={onNavigate} />
      )}
      {!held && merge?.kind !== 'writing' && <Composer
        references={figures.attached ? <>{referenceControl}{figures.choice}</> : referenceControl}
        mode={!figures.attached && !suggest && figures.choice}
        value={props.draft}
        suggestedQuestion={suggest ? node.suggestedQuestion : null}
        waitingForHistory={node.virtual === true && !exploring}
        generating={stream?.status === 'generating'}
        error={stream?.error}
        retryable={stream?.retryable ?? false}
        settingsError={SETTINGS_ERRORS.has(stream?.errorCode ?? '')}
        offline={props.offline}
        modelWait={props.modelWait}
        summaryNote={props.summaryNote}
        focusRequest={props.focusRequest + figures.focus}
        onChange={props.onDraft}
        onSend={figures.send}
        onCancel={props.onCancel}
        onRetry={props.onRetryLast}
        onOpenSettings={props.onOpenSettings}
      />}
      <Linger>
        {showTool && diagram?.id === node.id && (
          <DiagramDialog key={node.id} nodeId={node.id} messages={props.messages} selection={diagram.selection}
            readOnly={readOnly} onNavigate={onNavigate} onClose={() => setDiagram(undefined)} />
        )}
      </Linger>
    </main>
  );
}

function ConfirmLink({ parentTitle, onConfirm }: { parentTitle: string; onConfirm: () => void }) {
  return (
    <div className="confirm-link">
      <p>仍与「{parentTitle}」有关吗？</p>
      <button type="button" className="button primary" onClick={onConfirm}>确认关联</button>
    </div>
  );
}

/** 单独一块：算好了只重画这一行，不连累整段对话。 */
function Load({ nodeId, question, messages, onNavigate, picked, intent }: {
  intent: FigureIntent;
  picked?: SelectedReferences;
  nodeId: string; question: string; messages: Message[]; onNavigate: (nodeId: string, messageId?: string) => void;
}) {
  const last = messages[messages.length - 1];
  const estimate = useEstimate(nodeId, question.trim(), `${messages.length}:${last?.id}:${last?.status}`, picked, intent);
  return estimate && <ContextBar estimate={estimate} onNavigate={onNavigate} />;
}
