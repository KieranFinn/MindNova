import { memo, startTransition, useLayoutEffect, useRef, useState } from 'react';
import type { BranchTrigger } from '../intent/useIntentEngine';
import { perFrame } from '../../shared/motion';
import { onPhone } from '../../shared/shell';
import { Thinking } from '../../shared/Thinking';
import { AnswerIllustrations } from '../interactive/AnswerIllustrations';
import type { Anchor, EvidenceSpan, Message, StreamState } from '../../shared/types';
import { FollowUps } from '../analysis/FollowUps';
import { useTarget } from '../analysis/AnalysisAccess';
import { markRange, rangeOf } from './locate';
import { InlineAnswer } from '../interactive/InlineAnswer';
import { HtmlContent } from '../interactive/html/HtmlContent';
import { ContextReceipt } from './ContextDetails';
import { isPending } from './useMessageStream';
import { replyFeedback, type ModelField } from './thread';

export interface MessageActions {
  trigger?: BranchTrigger;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
  onRetry: (nodeId: string, requestId: string) => void;
  onRepair: (field: ModelField) => void;
  modelVersion?: number;
  onNavigate: (nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => void;
}

interface MessageItemProps extends MessageActions {
  message: Message;
  issue?: StreamState;
  output?: StreamState['output'];
  canBranch: boolean;
  answering: boolean;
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

/** 仅参与排版，按实际字宽、折行和接收方说明预留高度，避免读回时把最后一行往上挤。 */
const PendingFooter = memo(function PendingFooter({ branch }: { branch: boolean }) {
  const target = useTarget('followUps');
  return <div className="pending-footer" aria-hidden="true">
    <div className="message-actions">
      {branch && <><span className="text-button branch-button" data-label="从这里分支" />
        <span className="text-button follow-up-toggle" data-label="追问建议" /></>}
      <span className="text-button" data-label="图解" />
      <span className="text-button" data-label="生题" />
      <span className="text-button" data-label="复制" />
      {branch && target?.note && <span className="analysis-access panel-description" data-label={target.note} />}
    </div>
  </div>;
});

export const MessageItem = memo(function MessageItem({
  message, output, canBranch, retryRequestId, highlightedAt, highlightedQuote, highlightedSpan, trigger, onAsk, onRetry,
  issue, onRepair, modelVersion, onNavigate, answering,
}: MessageItemProps) {
  const text = useAnswer(output);
  const streaming = !!output;
  const content = streaming ? text : message.content;
  const article = useRef<HTMLElement>(null);
  // 能指到具体哪一句，就只标那一句，整条消息不闪
  const [exact, setExact] = useState(false);
  const complete = message.role === 'assistant' && message.status === 'completed';
  const feedback = retryRequestId || issue ? replyFeedback(message, issue, modelVersion) : undefined;
  const waiting = message.status === 'generating' && !content;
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

  const meta = <span className="message-meta">
    <span>{message.role === 'user' ? '你' : 'MindNova'}</span>
    {message.seq > 0 && <span>#{message.seq}</span>}
    {message.status === 'interrupted' && <span className="status-badge">未完成</span>}
    {message.status === 'generating' && <span className="waiting">正在回答</span>}
  </span>;
  const inline = onPhone && complete && !!message.context?.audit;
  const receipt = complete && message.context &&
    <ContextReceipt trace={message.context} message={message} onNavigate={onNavigate} lead={inline ? meta : undefined}/>;
  return (
    <><article
      ref={article}
      data-message-id={streaming ? undefined : message.id}
      data-testid={streaming ? 'stream-' + message.nodeId : undefined}
      aria-busy={streaming || undefined}
      data-status={streaming ? undefined : message.status}
      className={`message ${message.role}${streaming ? ' streaming' : ''} ${highlightedAt ? 'highlighted' : ''} ${isPending(message) ? 'arriving' : ''}`}
    >
      {stale && <span className="warning-banner" role="alert">原消息有变化，请重新核对出处。</span>}
      {highlightedAt && !stale && !exact && <span key={highlightedAt} className="highlight-flash" />}
      {!waiting && (inline ? receipt : meta)}
      {waiting ? <Thinking label="正在准备回答…" /> : message.role === 'assistant'
        ? <InlineAnswer text={content} messageId={message.id} requestId={message.requestId} complete={complete} streaming={streaming} />
        : <HtmlContent text={message.content} complete={message.status === 'completed'} authored={message.role === 'user'} />}
      {streaming && !waiting && <PendingFooter branch={canBranch && !!trigger} />}
      {!inline && receipt}
      {complete && (
        <AnswerIllustrations key={message.id} message={message} article={article}>
          {canBranch && trigger && (
            <>
              <button
                type="button"
                className="text-button branch-button"
                aria-expanded={trigger.active === message.id}
                disabled={answering}
                title={onPhone ? undefined : trigger.note}
                onClick={() => trigger.open(anchor)}
              >
                从这里分支
              </button>
              <FollowUps anchor={anchor} onAsk={onAsk} blocked={answering} />
            </>
          )}
        </AnswerIllustrations>
      )}
    </article>
    {feedback && <div className="message-feedback" role="alert">
      <span>{feedback.reason}</span>
      {retryRequestId && <button type="button" className="text-button branch-button"
        onClick={() => feedback.field ? onRepair(feedback.field) : onRetry(message.nodeId, retryRequestId)}>
        {feedback.action ?? (issue?.checkReply ? '重试原请求' : '重新生成')}
      </button>}
    </div>}
    </>
  );
});
