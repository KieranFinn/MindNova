import { useMemo } from 'react';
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
  onNavigate: (nodeId: string, messageId?: string) => void;
  onDraft: (value: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onRetryLast: () => void;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
  onBranchText: (anchor: Anchor, text: string) => Promise<void>;
}

export function ConversationPanel(props: ConversationPanelProps) {
  const { node, nodes, stream, onNavigate } = props;
  const path = useMemo(() => ancestorPath(nodes, node.id), [node.id, nodes]);
  const parent = node.parentId ? nodes[node.parentId] : undefined;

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
            {node.depth ? `第 ${node.depth} 层分支` : '起点'} · {node.rounds ? `${node.rounds} 轮对话` : '还没有对话'}
          </span>
        </div>
        <button className="icon-button tools-button" onClick={props.onOpenTools} aria-label="打开探索工具">探索</button>
      </header>

      {parent && node.forkMessageId && (
        <div className="source-banner">
          <span>来源：{parent.title} 的回答</span>
          <button onClick={() => onNavigate(parent.id, node.forkMessageId ?? undefined)}>回到来源回答 ↑</button>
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
        onBranch={props.onBranch}
        onAsk={props.onAsk}
        onKnowledge={props.onKnowledge}
        onRetry={props.onRetry}
      />
      <Composer
        value={props.draft}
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
