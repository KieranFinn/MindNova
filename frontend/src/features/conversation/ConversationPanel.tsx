import { useMemo } from 'react';
import { Hint } from '../../shared/Hint';
import type { Anchor, ConversationNode, Message, StreamState } from '../../shared/types';
import { Thinking } from '../../shared/Thinking';
import { ancestorPath } from '../graph/layout';
import { HeldBar, MergeCard, type MergeSide } from '../merge/MergeCard';
import { Composer } from './Composer';
import { ContextBar } from './ContextBar';
import { MessageList, type Highlight } from './MessageList';
import type { MessageActions } from './MessageItem';
import { useEstimate } from './useEstimate';

const SETTINGS_ERRORS = new Set(['llm_not_configured', 'llm_auth_failed', 'llm_no_balance', 'llm_model_not_found']);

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
  focusRequest: number;
  onOpenRegions: () => void;
  onOpenTools: () => void;
  onOpenSettings: () => void;
  onConfirmVirtual: (node: ConversationNode) => void;
  onNavigate: (nodeId: string, messageId?: string) => void;
  onDraft: (value: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onRetryLast: () => void;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
  onBranchText: (anchor: Anchor, text: string) => void;
  /** 打开的是灵感胶囊；regionName 是现在打开的区域，可以直接放进去。 */
  capsule?: { regionName?: string; onAdopt: () => void };
  /** 这个节点和融合有关时才有。 */
  merge?: MergeSide;
}

export function ConversationPanel(props: ConversationPanelProps) {
  const { node, nodes, stream, capsule, merge, onNavigate } = props;
  const held = merge?.kind === 'held';
  const path = useMemo(() => (nodes[node.id] ? ancestorPath(nodes, node.id) : [node]), [node, nodes]);
  const parent = node.parentId ? nodes[node.parentId] : undefined;
  // 从上级的哪句回答分出来的；抽象归拢的没有
  const through = node.sources.find((source) => source.sourceId === node.parentId)?.through;
  // 延伸时参考的那个；它的对话这里看不到，只说明有关
  const reference = nodes[node.sources.find((source) => source.kind === 'related')?.sourceId ?? ''];
  const answered = node.virtual && props.messages.some((item) => item.role === 'assistant' && item.status === 'completed');
  const exploring = node.virtual && !props.loading && !props.loadError
    && stream?.status !== 'generating' && !props.messages.some((item) => item.status === 'generating');

  return (
    <main className="conversation-panel">
      <header className="conversation-header">
        <button className="icon-button regions-button" onClick={props.onOpenRegions} aria-label="打开区域栏">区域</button>
        <div className="conversation-title">
          <nav className="breadcrumbs" aria-label="当前路径">
            {path.map((item, index) => (
              <span key={item.id}>
                {index > 0 && <span className="breadcrumb-separator">/</span>}
                <button
                  onClick={() => onNavigate(item.id)}
                  className={item.id === node.id ? 'current' : ''}
                  aria-current={item.id === node.id ? 'page' : undefined}
                >
                  {item.title}
                </button>
              </span>
            ))}
          </nav>
          <span className="depth-label">
            {node.virtual && (answered ? '待确认 · ' : '待探索 · ')}
            {merge?.kind === 'writing' ? '正在融合' : capsule ? '灵感胶囊' : node.depth ? `第 ${node.depth} 层分支` : node.mergeId ? '由融合而来' : '起点'} · {node.rounds ? `${node.rounds} 轮对话` : '还没有对话'}
          </span>
        </div>
        <button className="icon-button tools-button" onClick={props.onOpenTools} aria-label="打开探索工具">探索</button>
      </header>

      {capsule && (
        <div className="source-banner">
          <span>
            临时对话，不属于任何区域。
            <Hint id="capsule.keep" inline>{capsule.regionName ? '想留下，就拖进区域。' : '想留下，先建一个区域，再拖进去。'}</Hint>
          </span>
          {capsule.regionName && <button onClick={capsule.onAdopt}>放进「{capsule.regionName}」→</button>}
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
      ) : <MessageList
        node={node}
        messages={props.messages}
        stream={stream}
        loading={props.loading}
        loadError={props.loadError}
        highlight={props.highlight}
        onRetryLoad={props.onRetryLoad}
        onQuote={props.onQuote}
        onBranchText={props.onBranchText}
        canBranch={!node.virtual && !capsule && !held}
        readOnly={held}
        opening={merge?.kind === 'born' && merge.merge && <MergeCard {...merge} merge={merge.merge} />}
        onBranch={props.onBranch}
        onAsk={props.onAsk}
        onKnowledge={held ? undefined : props.onKnowledge}
        onRetry={props.onRetry}
      />}
      {exploring && answered && parent && (
        <ConfirmLink key={node.id} parentTitle={parent.title} onConfirm={() => props.onConfirmVirtual(node)} />
      )}
      {held && <HeldBar {...merge} />}
      {!held && merge?.kind !== 'writing' && !props.loading && (
        <Load key={`load-${node.id}`} nodeId={node.id} question={props.draft} messages={props.messages} onNavigate={onNavigate} />
      )}
      {!held && merge?.kind !== 'writing' && <Composer
        value={props.draft}
        suggestedQuestion={exploring && !answered ? node.suggestedQuestion : null}
        generating={stream?.status === 'generating'}
        error={stream?.error}
        retryable={stream?.retryable ?? false}
        settingsError={SETTINGS_ERRORS.has(stream?.errorCode ?? '')}
        offline={props.offline}
        focusRequest={props.focusRequest}
        onChange={props.onDraft}
        onSend={props.onSend}
        onCancel={props.onCancel}
        onRetry={props.onRetryLast}
        onOpenSettings={props.onOpenSettings}
      />}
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
function Load({ nodeId, question, messages, onNavigate }: {
  nodeId: string; question: string; messages: Message[]; onNavigate: (nodeId: string, messageId?: string) => void;
}) {
  const last = messages[messages.length - 1];
  const estimate = useEstimate(nodeId, question.trim(), `${messages.length}:${last?.id}:${last?.status}`);
  return estimate && <ContextBar estimate={estimate} onNavigate={onNavigate} />;
}
