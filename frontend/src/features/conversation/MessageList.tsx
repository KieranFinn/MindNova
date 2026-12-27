import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Hint } from '../../shared/Hint';
import { play } from '../../shared/motion';
import { Thinking } from '../../shared/Thinking';
import type { Anchor, ConversationNode, EvidenceSpan, Message, StreamState } from '../../shared/types';
import { MessageItem, type MessageActions } from './MessageItem';
import { SelectionToolbar } from './SelectionToolbar';
import type { DiagramSelection } from '../../shared/types';
import { threadItems } from './thread';

export interface Highlight {
  messageId: string;
  /** 具体是哪一句；没有就只指到整条消息。 */
  quote?: string;
  span?: EvidenceSpan;
  at: number;
}

interface MessageListProps extends MessageActions {
  node: ConversationNode;
  messages: Message[];
  stream?: StreamState;
  loading: boolean;
  loadError?: string;
  highlight: Highlight | null;
  onRetryLoad: () => void;
  onQuote: (text: string) => void;
  onBranchText: (anchor: Anchor, text: string) => void;
  onDiagram?: (selection: DiagramSelection) => void;
  /** 待探索的方向、灵感胶囊都还不能分支。 */
  canBranch: boolean;
  /** 对话最上面的内容，例如融合摘要。 */
  opening?: ReactNode;
  /** 只能看：不能引用、重试。 */
  readOnly?: boolean;
}

/** 离底部这么近就算“正在看最新的”，新内容出来时跟着往下走。 */
const FOLLOW_DISTANCE = 60;

export const MessageList = memo(function MessageList({
  node, messages, stream, loading, loadError, highlight, onRetryLoad, onQuote, onBranchText, onDiagram, canBranch, opening, readOnly, ...actions
}: MessageListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const places = useRef(new Map<string, number>());
  const generating = stream?.status === 'generating';
  // 文字排版让输入优先，不能使用旧请求的分片。
  const deferred = useDeferredValue(generating ? stream : undefined);
  const settled = !generating ? '' : deferred?.nodeId === node.id && deferred.requestId === stream.requestId ? deferred.content : stream.content;
  const items = useMemo(() => {
    const parts = threadItems(messages, stream);
    if (generating) parts.push({ message: {
      id: 'stream-' + stream.requestId, nodeId: node.id, role: 'assistant', status: 'generating',
      content: settled, requestId: stream.requestId, createdAt: '', context: null, seq: 0,
    }, retryRequestId: null });
    return parts;
  }, [messages, stream, generating, node.id, settled]);
  const ready = messages.length > 0 || !loading;

  // 切换节点：引用跳转听引用的；否则回到上次看的位置，第一次打开就到最新一条
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !ready) return;
    const place = places.current.get(node.id);
    following.current = !highlight && place === undefined;
    if (!highlight) box.scrollTop = place ?? box.scrollHeight;
  }, [node.id, ready, highlight]);

  // 换了节点，内容到齐了再淡入
  useLayoutEffect(() => {
    if (ready) play(column.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
  }, [node.id, ready]);

  // 自己刚发出提问，一定要看到
  useLayoutEffect(() => {
    if (!generating || !scroller.current) return;
    following.current = true;
    scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [stream?.requestId, generating]);

  // 内容变高（流式输出、公式加载完）时，只有本来就在底部的人才跟着走，往上翻着看的不会被拽下来
  useEffect(() => {
    if (!column.current) return;
    const observer = new ResizeObserver(() => {
      if (following.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    });
    observer.observe(column.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className="message-scroll"
      data-testid="message-list"
      ref={scroller}
      onScroll={(event) => {
        const box = event.currentTarget;
        following.current = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_DISTANCE;
        if (following.current) places.current.delete(node.id);
        else places.current.set(node.id, box.scrollTop);
      }}
    >
      <div className="message-column" ref={column}>
        {!ready && <Thinking late label="正在加载当前节点消息…" />}
        {loadError && (
          <div className="center-state error-text" role="alert">
            {loadError}<button className="text-button" onClick={onRetryLoad}>重试</button>
          </div>
        )}
        {opening}
        {ready && !loadError && !items.length && !generating && !opening && (
          <div className="empty-conversation">
            <h2>{node.virtual || node.abstractionReason ? node.title : '从一个新问题开始'}</h2>
            {node.virtual ? (
              <Hint id="talk.virtual">可以直接问下方的问题，也可以改成你想问的。收到完整回答后，再确认这个主题是否与上层有关。确认后，图谱中的虚线就会变成实线。</Hint>
            ) : node.abstractionReason ? <p>{node.abstractionReason}</p> : node.sources.some((source) => source.through) ? (
              <Hint id="talk.branch">这里是独立的分支。模型看得到来源路径上的内容，但它们不会复制成这里的聊天气泡，之后聊的也不会影响别的分支。</Hint>
            ) : <Hint id="talk.first">每条完整的回答，都可以从那里分出一条新的路径。</Hint>}
          </div>
        )}
        {items.map(({ message, retryRequestId }) => (
          <MessageItem
            key={message.role === 'assistant' && message.requestId ? node.id + ':' + message.requestId : message.id}
            streaming={generating && message.role === 'assistant' && message.requestId === stream.requestId}
            message={message}
            canBranch={canBranch}
            retryRequestId={readOnly ? null : retryRequestId}
            highlightedAt={highlight?.messageId === message.id ? highlight.at : null}
            highlightedQuote={highlight?.messageId === message.id ? highlight.quote : undefined}
            highlightedSpan={highlight?.messageId === message.id ? highlight.span : undefined}
            {...actions}
          />
        ))}
        <SelectionToolbar
          container={column} nodeId={node.id} messages={messages} onQuote={readOnly ? undefined : onQuote}
          onBranch={canBranch ? onBranchText : undefined}
          onDiagram={onDiagram}
        />
      </div>
    </div>
  );
});
