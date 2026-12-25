import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorText, getMessages } from '../../shared/api';
import { Thinking } from '../../shared/Thinking';
import type { Message } from '../../shared/types';
import { markRange, rangeOf } from '../conversation/locate';
import { Markdown } from '../conversation/Markdown';

export interface Spot { messageId: string; quote: string; at: number }

/** 来源的对话，只能看。从草稿里点“第几条”过来的，停在那一句。 */
export function SourceTalk({ nodeId, spot }: { nodeId: string; spot: Spot | null }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    getMessages(nodeId).then(
      (found) => { if (active) setMessages(found.filter((message) => message.content.trim())); },
      (cause) => { if (active) setError(errorText(cause, '原文读取失败')); },
    );
    return () => { active = false; };
  }, [nodeId]);

  useLayoutEffect(() => {
    if (!spot || !messages) return;
    const article = list.current?.querySelector(`[data-message-id="${spot.messageId}"]`);
    if (!article) return;
    const range = rangeOf(article, spot.quote);
    (range?.startContainer.parentElement ?? article).scrollIntoView({ block: 'center' });
    return (range && markRange(range)) ?? undefined;
  }, [spot, messages]);

  if (error) return <p className="error-text">{error}</p>;
  if (!messages) return <Thinking late label="正在读取原文…" />;
  return (
    <div className="source-talk" ref={list}>
      {messages.map((message) => (
        <article key={message.id} className={`message ${message.role}`} data-message-id={message.id}>
          <div className="message-meta"><span>{message.role === 'user' ? '你' : 'MindNova'}</span><span>#{message.seq}</span></div>
          <Markdown text={message.content} keepLineBreaks={message.role === 'user'} />
        </article>
      ))}
    </div>
  );
}
