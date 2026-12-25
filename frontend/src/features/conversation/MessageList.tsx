import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { play } from '../../shared/motion';
import { Skeleton, Thinking } from '../../shared/Thinking';
import type { Anchor } from '../../app/useWorkspace';
import type { ConversationNode, Message, StreamState } from '../../shared/types';
import { Markdown } from './Markdown';
import { MessageItem, type MessageActions } from './MessageItem';
import { SelectionToolbar } from './SelectionToolbar';
import { threadItems } from './thread';

export interface Highlight {
  messageId: string;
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
  onBranchText: (anchor: Anchor, text: string) => Promise<void>;
  /** 待探索的方向、灵感胶囊都还不能分支。 */
  canBranch: boolean;
}

/** 离底部这么近就算“正在看最新的”，新内容出来时跟着往下走。 */
const FOLLOW_DISTANCE = 60;

export const MessageList = memo(function MessageList({
  node, messages, stream, loading, loadError, highlight, onRetryLoad, onQuote, onBranchText, canBranch, ...actions
}: MessageListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const places = useRef(new Map<string, number>());
  const items = useMemo(() => threadItems(messages, stream), [messages, stream]);
  const generating = stream?.status === 'generating';
  const ready = messages.length > 0 || !loading;

  // 切换节点：引用跳转听引用的；否则回到上次看的位置，第一次打开就到最新一条
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !ready) return;
    const place = places.current.get(node.id);
    following.current = !highlight && place === undefined;
    if (!highlight) box.scrollTop = place ?? box.scrollHeight;
  }, [node.id, ready, highlight]);

  // 往深处走，内容从下面上来；回到上层，从上面下来。和图谱上的方向一致
  const depth = useRef(node.depth);
  useLayoutEffect(() => {
    if (!ready) return;
    const from = Math.sign(node.depth - depth.current) * 18;
    depth.current = node.depth;
    play(column.current, [{ opacity: 0, transform: `translateY(${from}px)` }, { opacity: 1, transform: 'none' }], { duration: 300 });
    // 只在换了节点、内容到齐的那一刻放一次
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
        {!ready && <Skeleton lines={5} label="正在加载当前节点消息…" />}
        {loadError && (
          <div className="center-state error-text" role="alert">
            {loadError}<button className="text-button" onClick={onRetryLoad}>重试</button>
          </div>
        )}
        {ready && !loadError && !items.length && !generating && (
          <div className="empty-conversation">
            <h2>{node.virtual || node.abstractionReason ? node.title : '从一个新问题开始'}</h2>
            {node.virtual ? (
              <p>试着改写下方的问题。收到完整回答后，再确认这个主题是否与上层有关。确认后，图谱中的虚线就会变成实线。</p>
            ) : (
              <p>{node.abstractionReason || (node.forkMessageId
                ? '这里是独立的分支。模型看得到来源路径上的内容，但它们不会复制成这里的聊天气泡，之后聊的也不会影响别的分支。'
                : '每条完整的回答，都可以从那里分出一条新的路径。')}</p>
            )}
          </div>
        )}
        {items.map(({ message, retryRequestId }) => (
          <MessageItem
            key={message.id}
            message={message}
            canBranch={canBranch}
            retryRequestId={retryRequestId}
            highlightedAt={highlight?.messageId === message.id ? highlight.at : null}
            {...actions}
          />
        ))}
        {generating && <StreamingMessage nodeId={node.id} text={stream.content} />}
        <SelectionToolbar
          container={column} nodeId={node.id} messages={messages} onQuote={onQuote}
          onBranch={canBranch ? onBranchText : undefined}
        />
      </div>
    </div>
  );
});

function StreamingMessage({ nodeId, text }: { nodeId: string; text: string }) {
  // 排版跟不上时跳过中间状态，打字和滚动不会卡
  const settled = useDeferredValue(text);
  return (
    <article className="message assistant streaming" data-testid={`stream-${nodeId}`} aria-busy="true">
      <div className="message-meta"><span>MindNova</span>{text && <span className="pulse">正在回答</span>}</div>
      {text ? <Markdown text={settled} /> : <Thinking label="正在思考…" />}
    </article>
  );
}
