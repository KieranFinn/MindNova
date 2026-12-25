import { memo, useEffect, useRef } from 'react';
import { isCompletionKey, isComposingKey, isSubmitKey } from '../../shared/keyboard';

interface ComposerProps {
  value: string;
  suggestedQuestion?: string | null;
  generating: boolean;
  error?: string;
  retryable: boolean;
  /** 这个错误要去设置里解决，光重试没用。 */
  settingsError: boolean;
  /** 正在用离线演示模型，回答不是真的。 */
  offline: boolean;
  /** 数字一变就把光标放进输入框：新建分支、引用之后可以直接打字。 */
  focusRequest: number;
  onChange: (value: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onOpenSettings: () => void;
}

/** 手机键盘没有 Shift+回车，回车就用来换行，发送点按钮。 */
const TOUCH = window.matchMedia('(hover: none)').matches;

export const Composer = memo(function Composer({
  value, suggestedQuestion, generating, error, retryable, settingsError, offline, focusRequest,
  onChange, onSend, onCancel, onRetry, onOpenSettings,
}: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  // 虚影不算草稿，只有明确补全后才写进当前节点。
  const suggestion = generating ? null : suggestedQuestion?.trim();
  const ghost = !value && suggestion;
  const unchanged = suggestion && value.trim() === suggestion;
  const canSend = !generating && !!value.trim() && !unchanged;
  function complete() {
    if (!ghost) return;
    onChange(ghost);
    input.current?.focus();
  }

  useEffect(() => {
    if (!focusRequest || !input.current) return;
    input.current.focus();
    input.current.setSelectionRange(input.current.value.length, input.current.value.length);
  }, [focusRequest]);

  return (
    <div className="composer">
      {error && (
        <div className="inline-error" role="alert">
          <span>{error}</span>
          {settingsError && <button type="button" onClick={onOpenSettings}>打开设置</button>}
          {retryable && <button type="button" onClick={onRetry}>重试原请求</button>}
        </div>
      )}
      <div className="composer-row">
        <textarea
          ref={input}
          aria-label="输入消息"
          className={ghost ? 'question-preview' : undefined}
          value={value}
          rows={2}
          placeholder={ghost || (generating ? '回答生成中，可以先写下一个问题' : TOUCH ? '输入一个问题' : '输入一个问题，Enter 发送，Shift + Enter 换行')}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            const key = event.nativeEvent;
            if (ghost && isCompletionKey(key)) {
              event.preventDefault();
              complete();
            } else if (!TOUCH && isSubmitKey(key)) {
              event.preventDefault();
              if (canSend) onSend();
            } else if (key.key === 'Escape' && generating && !isComposingKey(key)) {
              event.preventDefault(); // 窗口全屏时，不让这一下 Esc 顺带退出全屏
              onCancel();
            }
          }}
        />
        {generating ? (
          <button type="button" className="button secondary send-button" title="Esc" onClick={onCancel}>停止</button>
        ) : ghost ? (
          <button type="button" className="button secondary send-button" onClick={complete}>补全</button>
        ) : (
          <button
            type="button"
            className="button primary send-button"
            disabled={!canSend}
            onClick={() => {
              onSend();
              input.current?.focus();
            }}
          >
            发送
          </button>
        )}
      </div>
      {(ghost || unchanged) && (
        <div className="composer-hint composer-suggestion" role="status">
          {unchanged ? '请先把预设问题改成你自己的提问，再发送。'
            : TOUCH ? '点“补全”后改写，也可以直接输入自己的问题。' : '按 Tab 或 Enter 补全后改写，也可以直接输入自己的问题。'}
        </div>
      )}
      <div className="composer-hint">
        {offline ? (
          <>
            现在是离线演示，回答只是占位内容。
            <button type="button" className="text-button" onClick={onOpenSettings}>接入真正的模型</button>
          </>
        ) : '完整的回答才会保存成可以分叉、可以分析的来源'}
      </div>
    </div>
  );
});
