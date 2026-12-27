import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Thinking } from '../../shared/Thinking';
import { AnswerIllustrations } from '../interactive/AnswerIllustrations';
import type { Anchor, EvidenceSpan, Message } from '../../shared/types';
import { FollowUps } from '../analysis/FollowUps';
import { BranchForm } from './BranchForm';
import { markRange, rangeOf } from './locate';
import { InlineAnswer } from '../interactive/InlineAnswer';
import { HtmlContent } from '../interactive/html/HtmlContent';
import { receiptText } from './receipt';
import { isPending } from './useMessageStream';

export interface MessageActions {
  onBranch: (anchor: Anchor, title: string) => void;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
  /** 灵感胶囊里没有知识卡，就不给。 */
  onKnowledge?: (message: Message) => void;
  onRetry: (nodeId: string, requestId: string) => void;
}

interface MessageItemProps extends MessageActions {
  message: Message;
  streaming?: boolean;
  canBranch: boolean;
  retryRequestId: string | null;
  /** 从引用跳过来的时刻；每次跳转都不同，所以同一条点两次也会再闪一下。 */
  highlightedAt: number | null;
  highlightedQuote?: string;
  highlightedSpan?: EvidenceSpan;
}

export const MessageItem = memo(function MessageItem({
  message, streaming, canBranch, retryRequestId, highlightedAt, highlightedQuote, highlightedSpan, onBranch, onAsk, onKnowledge, onRetry,
}: MessageItemProps) {
  const [branching, setBranching] = useState(false);
  const article = useRef<HTMLElement>(null);
  // 能指到具体哪一句，就只标那一句，整条消息不闪
  const [exact, setExact] = useState(false);
  const complete = message.role === 'assistant' && message.status === 'completed';
  const anchor = { nodeId: message.nodeId, messageId: message.id };
  const stale = highlightedSpan && message.revision && message.revision !== highlightedSpan.revision;

  useLayoutEffect(() => {
    if (!highlightedAt || !article.current || stale) return;
    const position = highlightedSpan && { ...highlightedSpan, original: message.content };
    const range = highlightedQuote ? rangeOf(article.current, highlightedQuote, position) : null;
    const spot = range?.startContainer.parentElement ?? article.current;
    spot.scrollIntoView({ block: 'center' });
    const unmark = range && markRange(range);
    setExact(Boolean(unmark));
    return unmark ?? undefined;
  }, [highlightedAt, highlightedQuote, highlightedSpan, message.content, stale]);

  return (
    <article
      ref={article}
      data-message-id={streaming ? undefined : message.id}
      data-testid={streaming ? 'stream-' + message.nodeId : undefined}
      aria-busy={streaming || undefined}
      data-status={streaming ? undefined : message.status}
      className={`message ${message.role}${streaming ? ' streaming' : ''} ${highlightedAt ? 'highlighted' : ''} ${isPending(message) ? 'arriving' : ''}`}
    >
      {stale && <span className="warning-banner" role="alert">原消息有变化，请重新核对出处。</span>}
      {highlightedAt && !stale && !exact && <span key={highlightedAt} className="highlight-flash" />}
      <div className="message-meta">
        <span>{message.role === 'user' ? '你' : 'MindNova'}</span>
        {message.seq > 0 && <span>#{message.seq}</span>}
        {message.status === 'interrupted' && <span className="status-badge">未完成</span>}
        {message.status === 'generating' && (!streaming || message.content) &&
          <span className="waiting">{streaming ? '正在回答' : '正在生成，请稍等…'}</span>}
      </div>
      {streaming && !message.content ? <Thinking label="正在思考…" /> : message.role === 'assistant'
        ? <InlineAnswer text={message.content} messageId={message.id} requestId={message.requestId} complete={complete} streaming={streaming} />
        : <HtmlContent text={message.content} complete={message.status === 'completed'} authored={message.role === 'user'} />}
      {complete && message.context && <p className="receipt">{receiptText(message.context)}</p>}
      {complete && (
        <AnswerIllustrations key={message.id} message={message} article={article}>
          {canBranch && (
            <>
              <button
                type="button"
                className="text-button branch-button"
                aria-expanded={branching}
                onClick={() => setBranching(!branching)}
              >
                从这里分支
              </button>
              <FollowUps anchor={anchor} onAsk={onAsk} />
            </>
          )}
          {onKnowledge && <button type="button" className="text-button" onClick={() => onKnowledge(message)}>知识卡</button>}
        </AnswerIllustrations>
      )}
      {retryRequestId && (
        <div className="message-actions">
          <span className="muted">这个问题还没有得到完整回答</span>
          <button type="button" className="text-button branch-button" onClick={() => onRetry(message.nodeId, retryRequestId)}>
            重新生成
          </button>
        </div>
      )}
      {canBranch && branching && (
        <BranchForm
          defaultTitle={`探索 ${message.seq}`}
          onCreate={(title) => onBranch(anchor, title)}
          onDone={() => setBranching(false)}
        />
      )}
    </article>
  );
});
