import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, errorText, getFollowUps } from '../../shared/api';
import { Thinking } from '../../shared/Thinking';
import { inertRef } from '../../shared/Linger';
import { onPhone } from '../../shared/shell';
import type { Anchor } from '../../shared/types';
import { Disclosure, type Target, useTarget } from './AnalysisAccess';

/** 追问建议只显示在当前回答内，离开时取消。跨会话任务使用 useBackgroundAction。 */
function useFollowUpAction() {
  const target = useTarget('followUps');
  const controller = useRef<AbortController | null>(null);
  const [active, setActive] = useState<Target | null>(null);
  const [stopping, setStopping] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);
  function begin() {
    if (controller.current || !target) return;
    const pending = new AbortController();
    controller.current = pending;
    setActive(target);
    setStopping(false);
    return {
      version: target.version, signal: pending.signal,
      finish() {
        if (controller.current !== pending) return;
        controller.current = null;
        setActive(null);
        setStopping(false);
      },
    };
  }
  function stop() {
    if (!controller.current) return;
    setStopping(true);
    controller.current.abort();
  }
  return { begin, stop, stopping, running: !!active, target: active ?? target };
}

interface FollowUpsProps {
  anchor: Anchor;
  blocked: boolean;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
}

/** 追问：点一条建议，或自己写一个，都会从这条回答分出新分支并马上提问。 */
export function FollowUps({ anchor, onAsk, blocked }: FollowUpsProps) {
  const [questions, setQuestions] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const [open, setOpen] = useState(false);
  const access = useFollowUpAction();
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
    if (blocked || !question.trim()) return;
    setOwn('');
    setOpen(false);
    void onAsk(anchor, question.trim()); // 没建成时，问题会回到输入框
  }

  return (
    <>
      <button type="button" className="text-button follow-up-toggle" aria-expanded={open} aria-describedby={describedBy}
        disabled={access.running ? access.stopping : blocked || (!access.target && !questions.length)}
        onClick={access.running ? access.stop : toggle}>
        {access.running ? access.stopping ? '正在停止' : '停止追问' : '追问建议'}
      </button>
      {!questions.length && <Disclosure id={description} target={access.target} />}
      {open && (
        <div className="suggestion-list" ref={inertRef(blocked)}>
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
