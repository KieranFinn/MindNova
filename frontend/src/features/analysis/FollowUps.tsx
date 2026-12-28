import { useId, useState } from 'react';
import { ApiError, errorText, getFollowUps } from '../../shared/api';
import { Thinking } from '../../shared/Thinking';
import { onPhone } from '../../shared/shell';
import type { Anchor } from '../../shared/types';
import { Disclosure, useAnalysisAction } from './AnalysisAccess';

interface FollowUpsProps {
  anchor: Anchor;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
}

/** 追问：点一条建议，或自己写一个，都会从这条回答分出新分支并马上提问。 */
export function FollowUps({ anchor, onAsk }: FollowUpsProps) {
  const [questions, setQuestions] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const [open, setOpen] = useState(false);
  const access = useAnalysisAction('followUps');
  const description = useId();
  const describedBy = !questions.length && access.target?.note ? description : undefined;
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const task = access.begin();
    if (!task) return;
    setStopped(false);
    setError('');
    try {
      setQuestions(await getFollowUps(anchor.nodeId, anchor.messageId, task));
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'operation_cancelled') setStopped(true);
      else setError(errorText(cause, '追问生成失败'));
    } finally {
      task.finish();
    }
  }

  function toggle() {
    setOpen(!open);
    // 会花钱的请求只放在点击里，不放在 effect 里：开发模式下 effect 会执行两遍
    // 失败或已停止后，重新展开只是看原结果。只有按「重试」才另发一次。
    if (!open && !questions.length && !error && !stopped) void load();
  }

  function ask(question: string) {
    if (!question.trim()) return;
    setOwn('');
    setOpen(false);
    void onAsk(anchor, question.trim()); // 没建成时，问题会回到输入框
  }

  return (
    <>
      <button type="button" className="text-button" aria-expanded={open} aria-describedby={describedBy}
        disabled={access.running || (!access.target && !questions.length)} onClick={toggle}>追问建议</button>
      {access.running && <button type="button" className="text-button" disabled={access.stopping}
        onClick={access.stop}>{access.stopping ? '正在停止…' : '停止追问'}</button>}
      {!questions.length && <Disclosure id={description} target={access.target} />}
      {open && (
        <div className="suggestion-list">
          {questions.map((question) => (
            <button type="button" key={question} onClick={() => ask(question)}>{question}</button>
          ))}
          {access.running && <Thinking label={access.stopping ? '正在确认结果…' : '正在想可以往哪问…'} />}
          {(error || stopped) && (
            <div className={stopped ? 'muted' : 'error-text'} role={stopped ? 'status' : 'alert'}>
              {stopped ? '已停止生成追问建议。' : error}
              <button type="button" className="text-button" aria-describedby={describedBy} disabled={!access.target}
                onClick={() => void load()}>重试</button>
            </div>
          )}
          <form
            className="own-question"
            onSubmit={(event) => {
              event.preventDefault();
              ask(own);
            }}
          >
            <input
              aria-label="自己写一个追问"
              enterKeyHint={onPhone ? 'send' : undefined}
              placeholder="或者自己写一个，会开新分支来问"
              value={own}
              onChange={(event) => setOwn(event.target.value)}
            />
            <button className="button secondary" disabled={!own.trim()}>分支追问</button>
          </form>
        </div>
      )}
    </>
  );
}
