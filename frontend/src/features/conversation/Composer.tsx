import { memo, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { Hint, useHint } from '../../shared/Hint';
import { IdeaNote } from '../inspiration/Idea';
import type { Preview } from '../inspiration/useInspiration';
import { isCompletionKey, isComposingKey, isSubmitKey } from '../../shared/keyboard';
import { onPhone } from '../../shared/shell';

export interface ComposerControls {
  inspiration?: Preview;
  /** 正在用离线演示模型，回答不是真的。 */
  offline: boolean;
  modelWait?: ReactNode;
  summaryNote?: string;
  /** 数字一变就把光标放进输入框：新建分支、引用之后可以直接打字。 */
  focusRequest: number;
  onCancel: () => void;
  onOpenSettings: () => void;
}

interface ComposerProps extends ComposerControls {
  value: string;
  suggestedQuestion?: string | null;
  waitingForHistory: boolean;
  generating: boolean;
  error?: string;
  retryable: boolean;
  /** 这个错误要去设置里解决，光重试没用。 */
  settingsError: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
  onRetry: () => void;
  references?: ReactNode;
  mode?: ReactNode;
}

/** 安卓接鼠标或手写笔时也可能支持悬停。回车仍只换行，发送点按钮。 */
const TOUCH = onPhone || window.matchMedia('(hover: none)').matches;

export const Composer = memo(function Composer({
  value, suggestedQuestion, inspiration, waitingForHistory, generating, error, retryable, settingsError, offline, modelWait, summaryNote, focusRequest,
  onChange, onSend, onCancel, onRetry, onOpenSettings, references, mode,
}: ComposerProps) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  // 虚影不算草稿，只有明确补全后才写进当前节点。
  const composing = useRef(false);
  const prompt = inspiration && !inspiration.filled ? inspiration.idea.prompt : suggestedQuestion;
  const suggestion = generating ? null : prompt?.trim();
  const ghost = !value && suggestion;
  const canSend = !modelWait && !waitingForHistory && !generating && !!value.trim();
  const [teachKeys, watchKeys] = useHint<HTMLTextAreaElement>('composer.keys', !TOUCH && !value && !ghost && !generating);
  const attach = useCallback((element: HTMLTextAreaElement | null) => {
    input.current = element;
    watchKeys(element);
  }, [watchKeys]);
  function complete() {
    if (!ghost || composing.current || input.current?.value) return;
    if (inspiration) inspiration.complete();
    else onChange(ghost);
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
      {references && !generating && <div className="reference-row">{references}</div>}
      {inspiration && !generating && <IdeaNote key={inspiration.idea.token} preview={inspiration} />}
      <div className="composer-row">
        <textarea
          ref={attach}
          aria-label="输入消息"
          enterKeyHint={TOUCH ? 'enter' : undefined}
          className={ghost ? 'question-preview' : undefined}
          value={value}
          rows={2}
          placeholder={ghost || (generating ? '回答生成中，可以先写下一个问题' : TOUCH || !teachKeys ? '输入一个问题' : '输入一个问题，Enter 发送，Shift + Enter 换行')}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onBlur={() => { composing.current = false; }}
          onChange={(event) => {
            inspiration?.typed(event.target.value);
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            const key = event.nativeEvent;
            if (composing.current || isComposingKey(key)) return;
            if (inspiration && key.key === 'Escape') {
              event.preventDefault();
              inspiration.close();
            } else if (ghost && (!TOUCH || key.key === 'Tab') && isCompletionKey(key)) {
              event.preventDefault();
              if (!key.repeat) complete();
            } else if (!TOUCH && isSubmitKey(key)) {
              event.preventDefault();
              // 按住不放时，补全之后不能接着就发出去
              if (canSend && !key.repeat) onSend();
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
            onClick={event => {
              if (composing.current || (inspiration && event.detail > 1)) return;
              onSend();
              input.current?.focus();
            }}
          >
            发送
          </button>
        )}
      </div>
      {ghost && inspiration && <div className="composer-hint composer-suggestion">
        {TOUCH ? '补全后可修改，确认发送才会在当前节点提问。' : 'Tab 或 Enter 只补全。可改写，再发送到当前对话。'}
      </div>}
      {ghost && !inspiration && (
        <Hint id="composer.fill" className="composer-hint composer-suggestion">
          {TOUCH ? '点“补全”填进来，直接发送或改一改都行。' : '按 Tab 或 Enter 填进来，再按 Enter 发送，也可以先改一改。'}
        </Hint>
      )}
      <div className="composer-notes">
      {modelWait || (offline ? (
        <div className="composer-hint">
          现在是离线演示，回答只是占位内容。
          <button type="button" className="text-button" onClick={onOpenSettings}>接入真正的模型</button>
        </div>
      ) : <Hint id="composer.sources" className="composer-hint">完整的回答才会保存成可以分叉、可以分析的来源</Hint>)}
      {!generating && mode}
      </div>
      {summaryNote && <div className="composer-hint">{summaryNote}
        <button type="button" className="text-button" onClick={onOpenSettings}>查看分配</button>
      </div>}
    </div>
  );
});
