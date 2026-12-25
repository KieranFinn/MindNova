import { useState } from 'react';
import type { Anchor } from '../../app/useWorkspace';
import { errorText, getFollowUps } from '../../shared/api';
import { Skeleton } from '../../shared/Thinking';

interface FollowUpsProps {
  anchor: Anchor;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
}

/** 追问：点一条建议，或自己写一个，都会从这条回答分出新分支并马上提问。 */
export function FollowUps({ anchor, onAsk }: FollowUpsProps) {
  const [questions, setQuestions] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (loading) return;
    setLoading(true);
    setError('');
    try {
      setQuestions(await getFollowUps(anchor.nodeId, anchor.messageId));
    } catch (cause) {
      setError(errorText(cause, '追问生成失败'));
    } finally {
      setLoading(false);
    }
  }

  function toggle() {
    setOpen(!open);
    // 会花钱的请求只放在点击里，不放在 effect 里：开发模式下 effect 会执行两遍
    if (!open && !questions.length) void load();
  }

  async function ask(question: string) {
    if (asking || !question.trim()) return;
    setAsking(true);
    setError('');
    try {
      await onAsk(anchor, question.trim());
      setOwn('');
      setOpen(false);
    } catch (cause) {
      setError(errorText(cause, '追问发送失败'));
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      <button type="button" className="text-button" aria-expanded={open} onClick={toggle}>追问建议</button>
      {open && (
        <div className="suggestion-list">
          {questions.map((question) => (
            <button type="button" key={question} disabled={asking} onClick={() => void ask(question)}>{question}</button>
          ))}
          {loading && <Skeleton label="正在想可以往哪问…" />}
          {error && (
            <div className="error-text">
              {error}
              {!questions.length && <button type="button" className="text-button" onClick={() => void load()}>重试</button>}
            </div>
          )}
          <form
            className="own-question"
            onSubmit={(event) => {
              event.preventDefault();
              void ask(own);
            }}
          >
            <input
              aria-label="自己写一个追问"
              placeholder="或者自己写一个，会开新分支来问"
              value={own}
              onChange={(event) => setOwn(event.target.value)}
            />
            <button className="button secondary" disabled={asking || !own.trim()} aria-busy={asking}>分支追问</button>
          </form>
        </div>
      )}
    </>
  );
}
