import { useRead } from '../../shared/useRead';
import { memo, useLayoutEffect, useRef } from 'react';
import { getMessages } from '../../shared/api';
import { useLeaving } from '../../shared/Linger';
import { evidenceSource } from '../relations/spans';
import { Thinking } from '../../shared/Thinking';
import type { Evidence } from '../../shared/types';
import { markRange, rangeOf } from '../conversation/locate';
import { HtmlContent } from '../interactive/html/HtmlContent';

/** 来源的对话，只能看。从草稿里点“第几条”过来的，停在那一句。 */
export const SourceTalk = memo(function SourceTalk({ nodeId, regionId, spot }: { nodeId: string; regionId: string; spot: Evidence | null }) {
  const list = useRef<HTMLDivElement>(null);
  const leaving = useLeaving();
  const { data: messages, error } = useRead([nodeId, regionId], async signal => {
    const found = await getMessages(nodeId, regionId, signal);
    return found.filter(item => item.nodeId === nodeId && item.content.trim());
  }, '原文读取失败', leaving);

  const original = messages && spot && spot.nodeId === nodeId
    ? evidenceSource(messages, nodeId, spot.messageId, spot, spot.quote)?.content : undefined;
  const exact = Boolean(original);
  useLayoutEffect(() => {
    if (leaving || !spot || !original || !list.current) return;
    const article = list.current.querySelector<HTMLElement>(':scope > [aria-current="true"]');
    if (!article) return;
    const range = rangeOf(article, spot.quote, { original, start: spot.start, end: spot.end });
    (range?.startContainer.parentElement ?? article).scrollIntoView({ block: 'center' });
    return (range && markRange(range)) ?? undefined;
  }, [spot, original, leaving]);

  if (error) return <p role="alert" className="error-text">{error}</p>;
  if (!messages) return <Thinking late label="正在读取原文…" />;
  return (
    <div className="source-talk" ref={list}>
      {spot && !exact && <p role="alert" className="error-text">这句原话已经变化。请重新读取草稿后再核对。</p>}
      {messages.map((message) => (
        <article key={message.id} className={`message ${message.role}`} data-message-id={message.id}
          aria-current={exact && spot?.messageId === message.id ? 'true' : undefined}>
          <div className="message-meta"><span>{message.role === 'user' ? '你' : 'MindNova'}</span><span>#{message.seq}</span></div>
          <HtmlContent text={message.content} complete={message.status === 'completed'} authored={message.role === 'user'} />
        </article>
      ))}
    </div>
  );
});
