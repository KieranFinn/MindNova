import { memo, startTransition, useLayoutEffect, useRef, useState } from 'react';
import { perFrame } from '../../shared/motion';
import { Thinking } from '../../shared/Thinking';
import { AnswerIllustrations } from '../interactive/AnswerIllustrations';
import type { Anchor, EvidenceSpan, Message, StreamState } from '../../shared/types';
import { FollowUps } from '../analysis/FollowUps';
import { NameForm } from '../../shared/NameForm';
import { markRange, rangeOf } from './locate';
import { InlineAnswer } from '../interactive/InlineAnswer';
import { HtmlContent } from '../interactive/html/HtmlContent';
import { ContextReceipt } from './ContextDetails';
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
  output?: StreamState['output'];
  canBranch: boolean;
  retryRequestId: string | null;
  /** 从引用跳过来的时刻；每次跳转都不同，所以同一条点两次也会再闪一下。 */
  highlightedAt: number | null;
  highlightedQuote?: string;
  highlightedSpan?: EvidenceSpan;
}

/** 分片按帧合并，输入优先。切回生成中的节点时，直接读到最近一帧。 */
function useAnswer(output: StreamState['output']) {
  const [text, show] = useState('');
  useLayoutEffect(() => {
    show(output?.getState() ?? '');
    if (!output) return;
    const paint = perFrame((value: string) => startTransition(() => show(value)));
    const stop = output.subscribe((value, previous) => previous ? paint(value) : show(value));
    return () => { stop(); paint.cancel(); };
  }, [output]);
  return text;
}

export const MessageItem = memo(function MessageItem({
  message, output, canBranch, retryRequestId, highlightedAt, highlightedQuote, highlightedSpan, onBranch, onAsk, onKnowledge, onRetry,
}: MessageItemProps) {
  const text = useAnswer(output);
  const streaming = !!output;
  const content = streaming ? text : message.content;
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
        {message.status === 'generating' && (!streaming || content) &&
          <span className="waiting">{streaming ? '正在回答' : '正在生成，请稍等…'}</span>}
      </div>
      {streaming && !content ? <Thinking label="正在思考…" /> : message.role === 'assistant'
        ? <InlineAnswer text={content} messageId={message.id} requestId={message.requestId} complete={complete} streaming={streaming} />
        : <HtmlContent text={message.content} complete={message.status === 'completed'} authored={message.role === 'user'} />}
      {complete && message.context && <ContextReceipt trace={message.context} />}
      {!complete && message.context?.audit?.status === 'partial' && <div className="receipt">已收到部分回答，停止前的内容可能已计费。</div>}
      {message.role === 'user' && message.context?.audit?.status === 'notSent' && <div className="receipt">未提交给模型，请核对本次来源后重试。</div>}
      {message.role === 'user' && message.context?.audit?.status === 'unknown' && <div className="receipt">没有收到回答，无法确认服务端是否已受理。重试可能再次计费。</div>}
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
        <NameForm cancel className="branch-form" label="分支标题" buttonClass="button primary" submitLabel="创建分支"
          initial={`探索 ${message.seq}`}
          onSubmit={(title) => onBranch(anchor, title)}
          onDone={() => setBranching(false)}
        />
      )}
    </article>
  );
});
