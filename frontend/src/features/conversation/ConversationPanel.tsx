import { useMemo, useState } from 'react';
import { errorText } from '../../shared/api';
import type { ConversationNode, Message, StreamState } from '../../shared/types';
import { ancestorPath } from '../graph/layout';
import { Composer } from './Composer';
import { MessageList, type Highlight } from './MessageList';
import type { MessageActions } from './MessageItem';
import type { Anchor } from '../../app/useWorkspace';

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
  onConfirmVirtual: (node: ConversationNode) => Promise<void>;
  onNavigate: (nodeId: string, messageId?: string) => void;
  onDraft: (value: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onRetryLast: () => void;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
  onBranchText: (anchor: Anchor, text: string) => Promise<void>;
  /** 打开的是灵感胶囊；regionName 是现在打开的区域，可以直接放进去。 */
  capsule?: { regionName?: string; onAdopt: () => Promise<void> };
}

export function ConversationPanel(props: ConversationPanelProps) {
  const { node, nodes, stream, capsule, onNavigate } = props;
  const path = useMemo(() => (nodes[node.id] ? ancestorPath(nodes, node.id) : [node]), [node, nodes]);
  const parent = node.parentId ? nodes[node.parentId] : undefined;
  // 从上级的哪句回答分出来的；抽象归拢的没有
  const through = node.sources.find((source) => source.sourceId === node.parentId)?.through;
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
            {capsule ? '灵感胶囊' : node.depth ? `第 ${node.depth} 层分支` : '起点'} · {node.rounds ? `${node.rounds} 轮对话` : '还没有对话'}
          </span>
        </div>
        <button className="icon-button tools-button" onClick={props.onOpenTools} aria-label="打开探索工具">探索</button>
      </header>

      {capsule && (
        <div className="source-banner">
          <span>临时对话，不属于任何区域。{capsule.regionName ? '想留下，就拖进区域。' : '想留下，先建一个区域，再拖进去。'}</span>
          {capsule.regionName && <button onClick={() => void capsule.onAdopt().catch(() => undefined)}>放进「{capsule.regionName}」→</button>}
        </div>
      )}
      {parent && through && (
        <div className="source-banner">
          <span>来源：{parent.title} 的回答</span>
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

      <MessageList
        node={node}
        messages={props.messages}
        stream={stream}
        loading={props.loading}
        loadError={props.loadError}
        highlight={props.highlight}
        onRetryLoad={props.onRetryLoad}
        onQuote={props.onQuote}
        onBranchText={props.onBranchText}
        canBranch={!node.virtual && !capsule}
        onBranch={props.onBranch}
        onAsk={props.onAsk}
        onKnowledge={props.onKnowledge}
        onRetry={props.onRetry}
      />
      {exploring && answered && parent && (
        <ConfirmLink key={node.id} parentTitle={parent.title} onConfirm={() => props.onConfirmVirtual(node)} />
      )}
      <Composer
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
      />
    </main>
  );
}

function ConfirmLink({ parentTitle, onConfirm }: { parentTitle: string; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm();
    } catch (cause) {
      setError(errorText(cause, '确认关联失败，请重试'));
      setBusy(false);
    }
  }

  return (
    <div className="confirm-link">
      <div>
        <p>仍与「{parentTitle}」有关吗？</p>
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
      <button type="button" className="button primary" onClick={confirm} disabled={busy} aria-busy={busy}>
        {busy ? '确认中…' : '确认关联'}
      </button>
    </div>
  );
}
