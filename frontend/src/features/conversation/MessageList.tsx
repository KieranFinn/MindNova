import { memo, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Hint } from '../../shared/Hint';
import { onPhone } from '../../shared/shell';
import { useReadingPosition, type ReadingPosition } from './useReadingPosition';
import { Thinking } from '../../shared/Thinking';
import type { ConversationNode, DiagramSelection, EvidenceSpan, Message, StreamState } from '../../shared/types';
import { MessageItem, type MessageActions } from './MessageItem';
import { SelectionToolbar } from './SelectionToolbar';
import { threadItems } from './thread';

export interface Highlight {
  messageId: string;
  /** 具体是哪一句；没有就只指到整条消息。 */
  quote?: string;
  span?: EvidenceSpan;
  at: number;
}

export interface ThreadProps extends MessageActions {
  node: ConversationNode;
  messages: Message[];
  stream?: StreamState;
  loading: boolean;
  loadError?: string;
  highlight: Highlight | null;
  reading?: ReadingPosition;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
}

interface MessageListProps extends ThreadProps {
  hideEmpty?: boolean;
  onDiagram?: (selection: DiagramSelection) => void;
  /** 待探索的方向、灵感胶囊都还不能分支。 */
  canBranch: boolean;
  answering: boolean;
  /** 对话最上面的内容，例如融合摘要。 */
  opening?: ReactNode;
  /** 只能看：不能引用、重试。 */
  readOnly?: boolean;
}

export const MessageList = memo(function MessageList({
  node, messages, stream, loading, loadError, hideEmpty, highlight, reading, onRetryLoad, onQuote, onDiagram, canBranch, answering, opening, readOnly, ...actions
}: MessageListProps) {
  const generating = stream?.status === 'generating';
  const items = useMemo(() => {
    const parts = threadItems(messages, stream);
    if (generating) parts.push({ message: {
      id: 'stream-' + stream.requestId, nodeId: node.id, role: 'assistant', status: 'generating',
      content: stream.content, requestId: stream.requestId, createdAt: '', context: null, seq: 0,
    }, retryRequestId: null });
    return parts;
  }, [messages, stream, generating, node.id]);
  const ready = messages.length > 0 || !loading;

  const { scroller, column } = useReadingPosition(node.id, ready, highlight, generating ? stream.requestId : undefined, reading);
  const hasOpening = !!opening;
  useLayoutEffect(() => {
    if (hasOpening && highlight?.messageId === 'merge-opening') scroller.current?.scrollTo({ top: 0 });
  }, [highlight, hasOpening, scroller]);

  // Android 的原生选字浮条就在选区上方。把应用操作放在滚动区外，手指和系统浮条都不会挡住它。
  const selection = <SelectionToolbar
    container={column} nodeId={node.id} messages={messages} onQuote={readOnly ? undefined : onQuote}
    onBranch={canBranch && !answering ? actions.trigger?.open : undefined}
    onDiagram={onDiagram}
  />;
  return (<>
    <div className="message-scroll" data-testid="message-list" ref={scroller}>
      <div className="message-column" ref={column}>
        {!ready && <Thinking late label="正在加载当前节点消息…" />}
        {loadError && (
          <div className="center-state error-text" role="alert">
            {loadError}<button className="text-button" onClick={onRetryLoad}>重试</button>
          </div>
        )}
        {opening}
        {ready && !loadError && !items.length && !generating && !opening && !hideEmpty && (
          <div className="empty-conversation">
            <h2>{node.virtual || node.abstractionReason ? node.title : '从一个新问题开始'}</h2>
            {node.virtual ? (
              <Hint id="talk.virtual">可以直接问下方的问题，也可以改成你想问的。收到完整回答后，再确认这个主题是否与上层有关。确认后，图谱中的虚线就会变成实线。</Hint>
            ) : node.abstractionReason ? <p>{node.abstractionReason}</p> : node.sources.some((source) => source.through) ? (
              <Hint id="talk.branch">这里是独立的分支。模型看得到来源路径上的内容，但它们不会复制成这里的聊天气泡，之后聊的也不会影响别的分支。</Hint>
            ) : <Hint id="talk.first">每条完整的回答，都可以从那里分出一条新的路径。</Hint>}
          </div>
        )}
        {items.map(({ message, retryRequestId, issue }) => (
          <MessageItem
            key={message.role === 'assistant' && message.requestId ? node.id + ':' + message.requestId : message.id}
            output={generating && message.role === 'assistant' && message.requestId === stream.requestId ? stream.output : undefined}
            message={message}
            canBranch={canBranch}
            answering={answering}
            issue={readOnly || loadError ? undefined : issue}
            retryRequestId={readOnly || loadError ? null : retryRequestId}
            highlightedAt={highlight?.messageId === message.id ? highlight.at : null}
            highlightedQuote={highlight?.messageId === message.id ? highlight.quote : undefined}
            highlightedSpan={highlight?.messageId === message.id ? highlight.span : undefined}
            {...actions}
          />
        ))}
        {!onPhone && selection}
      </div>
    </div>
    {onPhone && selection}
  </>);
});
