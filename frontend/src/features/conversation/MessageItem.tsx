import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { Anchor } from '../../app/useWorkspace';
import { CopyButton } from '../../shared/CopyButton';
import type { Message } from '../../shared/types';
import { FollowUps } from '../analysis/FollowUps';
import { BranchForm } from './BranchForm';
import { markRange, rangeOf } from './locate';
import { Markdown } from './Markdown';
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
  canBranch: boolean;
  retryRequestId: string | null;
  /** 从引用跳过来的时刻；每次跳转都不同，所以同一条点两次也会再闪一下。 */
  highlightedAt: number | null;
  highlightedQuote?: string;
}

export const MessageItem = memo(function MessageItem({
  message, canBranch, retryRequestId, highlightedAt, highlightedQuote, onBranch, onAsk, onKnowledge, onRetry,
}: MessageItemProps) {
  const [branching, setBranching] = useState(false);
  const article = useRef<HTMLElement>(null);
  // 能指到具体哪一句，就只标那一句，整条消息不闪
  const [exact, setExact] = useState(false);
  const complete = message.role === 'assistant' && message.status === 'completed';
  const anchor = { nodeId: message.nodeId, messageId: message.id };

  useLayoutEffect(() => {
    if (!highlightedAt || !article.current) return;
    const range = highlightedQuote ? rangeOf(article.current, highlightedQuote) : null;
    const spot = range?.startContainer.parentElement ?? article.current;
    spot.scrollIntoView({ block: 'center' });
    const unmark = range && markRange(range);
    setExact(Boolean(unmark));
    return unmark ?? undefined;
  }, [highlightedAt, highlightedQuote]);

  return (
    <article
      ref={article}
      data-message-id={message.id}
      data-status={message.status}
      className={`message ${message.role} ${highlightedAt ? 'highlighted' : ''} ${isPending(message) ? 'arriving' : ''}`}
    >
      {highlightedAt && !exact && <span key={highlightedAt} className="highlight-flash" />}
      <div className="message-meta">
        <span>{message.role === 'user' ? '你' : 'MindNova'}</span>
        {message.seq > 0 && <span>#{message.seq}</span>}
        {message.status === 'interrupted' && <span className="status-badge">未完成</span>}
        {message.status === 'generating' && <span className="waiting">正在生成，请稍等…</span>}
      </div>
      <Markdown text={message.content} keepLineBreaks={message.role === 'user'} />
      {complete && message.context && <p className="receipt">{receiptText(message.context)}</p>}
      {complete && (
        <div className="message-actions">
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
          <CopyButton text={() => message.content} />
        </div>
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
