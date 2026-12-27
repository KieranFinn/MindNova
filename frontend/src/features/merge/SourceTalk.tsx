import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorText, getMessages } from '../../shared/api';
import { Thinking } from '../../shared/Thinking';
import type { Evidence, Message } from '../../shared/types';
import { markRange, rangeOf } from '../conversation/locate';
import { HtmlContent } from '../interactive/html/HtmlContent';

export interface Spot extends Evidence { at: number }

/** 来源的对话，只能看。从草稿里点“第几条”过来的，停在那一句。 */
export function SourceTalk({ nodeId, regionId, spot }: { nodeId: string; regionId: string; spot: Spot | null }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    getMessages(nodeId, regionId).then(
      (found) => { if (active) setMessages(found.filter((message) => message.content.trim())); },
      (cause) => { if (active) setError(errorText(cause, '原文读取失败')); },
    );
    return () => { active = false; };
  }, [nodeId, regionId]);

  const original = messages?.find((message) => message.id === spot?.messageId)?.content;
  const exact = Boolean(original && spot && Array.from(original).slice(spot.start, spot.end).join('') === spot.quote);
  useLayoutEffect(() => {
    if (!spot || !original || !exact || !list.current) return;
    const article = Array.from(list.current.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find((item) => item.dataset.messageId === spot.messageId);
    if (!article) return;
    const range = rangeOf(article, spot.quote, { original, start: spot.start, end: spot.end });
    (range?.startContainer.parentElement ?? article).scrollIntoView({ block: 'center' });
    return (range && markRange(range)) ?? undefined;
  }, [spot, original, exact]);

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
}
