import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Hint, useHint } from '../../shared/Hint';
import { IdeaNote } from '../inspiration/Idea';
import type { Preview } from '../inspiration/useInspiration';
import { isCompletionKey, isComposingKey, isSubmitKey } from '../../shared/keyboard';
import { onPhone } from '../../shared/shell';
import type { InlineHint } from '../intent/useIntentEngine';
import { ComposerAction, DismissPrediction } from './ComposerAction';
import { useSendPause } from '../companion/useSendPause';

export interface ComposerControls {
  /** 安卓前台可见的草稿。即使文字相同，切换节点和分支方向也要重新计时。 */
  phoneDraft?: string;
  inspiration?: Preview;
  /** 正在用离线演示模型，回答不是真的。 */
  offline: boolean;
  modelWait?: ReactNode;
  quickSettings?: ReactNode;
  quickSaving?: boolean;
  summaryNote?: string;
  /** 数字一变就把光标放进输入框：新建分支、引用之后可以直接打字。 */
  focusRequest: number;
  onCancel: () => void;
  onOpenSettings: (page?: 'model' | 'intent') => void;
}

interface ComposerProps extends ComposerControls {
  pulse?: 1|2;
  value: string;
  suggestedQuestion?: string | null;
  waitingForHistory: boolean;
  generating: boolean;
  error?: string;
  /** 这个错误要去设置里解决，光重试没用。 */
  settingsError: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
  references?: ReactNode;
  mode?: ReactNode;
  intent?: InlineHint;
  branch?: { source: ReactNode; close: () => void; predictive: boolean; hasOptions: boolean };
  source?: ReactNode;
  disclosure?: { note: string; local: boolean };
}

/** 安卓接鼠标或手写笔时也可能支持悬停。回车仍只换行，发送点按钮。 */
const TOUCH = onPhone || window.matchMedia('(hover: none)').matches;

/** 一帧内新收到的字一起淡入，不补帧、不回放，清空或手写时整层立即卸载。 */
function StreamingHint({ text }: { text: string }) {
  const [shown, setShown] = useState({ text, chunks: [text] });
  if (shown.text !== text) {
    const chunks = text.startsWith(shown.text)
      ? [...shown.chunks, text.slice(shown.text.length)] : [text];
    setShown({ text, chunks });
  }
  return <div aria-hidden="true" className="intent-stream">
    {shown.chunks.map((part, index) => <span key={index}>{part}</span>)}
  </div>;
}

export const Composer = memo(function Composer({
  pulse, phoneDraft, quickSettings, quickSaving,
  value, suggestedQuestion, inspiration, waitingForHistory, generating, error, settingsError, offline, modelWait, summaryNote, focusRequest,
  onChange, onSend, onCancel, onOpenSettings, references, mode, intent, branch, source, disclosure,
}: ComposerProps) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  // 虚影不算草稿，只有明确补全后才写进当前节点。
  const composing = useRef(false);
  const prompt = inspiration && !inspiration.filled ? inspiration.idea.prompt : suggestedQuestion ?? intent?.text;
  const suggestion = generating ? null : prompt?.trim();
  const ghost = !value && suggestion;
  const partial = !!(ghost && intent?.partial && !suggestedQuestion && !inspiration);
  const canSend = !quickSaving && !modelWait && !waitingForHistory && !generating && !!value.trim();
  const waiting = !!intent?.busy && !generating;
  const stopPrediction = intent?.stop ?? intent?.dismiss;
  const action = generating ? 'stop' : ghost && !partial ? 'fill' : waiting && !value ? 'predict' : branch ? 'branch' : 'send';
  useSendPause(input, composing, canSend ? phoneDraft : undefined, value);
  const signal = generating ? 'off' : waiting ? 'working' : intent?.failed ? 'failed'
    : (ghost && (inspiration || intent)) || (!value && branch?.hasOptions) ? 'ready'
    : disclosure || branch?.predictive || (source && intent) ? 'idle' : 'off';
  const dismiss = waiting && action !== 'predict' ? stopPrediction
    : !branch && !generating && !value && !intent?.related && (ghost || intent?.failed) ? intent?.dismiss : undefined;
  const [teachKeys, watchKeys] = useHint<HTMLTextAreaElement>('composer.keys', !TOUCH && !value && !ghost && !generating);
  const attach = useCallback((element: HTMLTextAreaElement | null) => {
    input.current = element;
    watchKeys(element);
  }, [watchKeys]);
  function complete() {
    if (!ghost || partial || composing.current || input.current?.value) return;
    if (inspiration) inspiration.complete();
    else if (intent) intent.fill();
    else onChange(ghost);
    input.current?.focus();
  }
  function act() {
    if (action === 'stop') return onCancel();
    if (action === 'predict') return stopPrediction?.();
    if (action === 'fill') return complete();
    if (composing.current || !canSend) return;
    onSend();
    if (onPhone) input.current?.blur();
    else input.current?.focus();
  }

  useEffect(() => {
    if (!focusRequest || !input.current) return;
    input.current.focus();
    input.current.setSelectionRange(input.current.value.length, input.current.value.length);
  }, [focusRequest]);

  return (
    <div className={branch || source ? 'composer intent-pad' : 'composer'}>
      {error && (
        <div className="inline-error" role="alert">
          <span>{error}</span>
          {settingsError && <button type="button" onClick={() => onOpenSettings('model')}>打开设置</button>}
        </div>
      )}
      {references && !generating && <div className="reference-row">{references}</div>}
      {inspiration && !generating && <IdeaNote key={inspiration.idea.token} preview={inspiration} />}
      {!branch && !generating && !value && intent?.failed && intent.warning &&
        <div className="intent-status" role="status">{intent.warning}</div>}
      {intent?.related && !value && <div className="intent-status">
        <span>灵感 · {intent.related}</span>
        <button type="button" className="text-button" onClick={intent.dismiss}>收起</button>
      </div>}
      <div className="composer-row">
        <div className={branch || source ? 'intent-field' : 'composer-field'}>
        {branch?.source ?? source}
        <div className="draft-entry">
        <textarea
          ref={attach}
          aria-label="输入消息"
          enterKeyHint={TOUCH ? 'enter' : undefined}
          className={partial ? 'intent-ghost streaming' : ghost ? intent ? 'intent-ghost' : 'question-preview' : undefined}
          value={value}
          rows={onPhone && !ghost ? 1 : 2}
          placeholder={ghost || (intent?.busy && (branch || source) ? '' : branch ? '在新分支里提问'
            : generating ? '输入下一个问题'
            : TOUCH || !teachKeys ? '输入一个问题' : '输入一个问题，Enter 发送，Shift + Enter 换行')}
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
            } else if (branch && key.key === 'Escape') {
              event.preventDefault();
              branch.close();
            } else if (intent && key.key === 'Escape' && !value) {
              event.preventDefault();
              intent.dismiss();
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
        {partial && ghost && <StreamingHint text={ghost}/>}
        {dismiss && <DismissPrediction stop={waiting} onClick={dismiss} />}
        {quickSettings}
        </div>
        </div>
        <ComposerAction action={action} state={signal} warning={intent?.warning} run={act} pulse={pulse}
          disabled={(action === 'send' || action === 'branch') && !canSend} />
      </div>
      {!onPhone && ghost && inspiration && <div className="composer-hint composer-suggestion">
        {TOUCH ? '补全后可修改，确认发送才会在当前节点提问。' : 'Tab 或 Enter 只补全。可改写，再发送到当前对话。'}
      </div>}
      {ghost && !inspiration && !intent && (
        <Hint id="composer.fill" className="composer-hint composer-suggestion">
          {TOUCH ? '点右侧图标补全，修改后再发。' : '按 Tab 或 Enter 填进来，再按 Enter 发送，也可以先改一改。'}
        </Hint>
      )}
      {!branch && <>
      <div className="composer-notes">
      {modelWait || (offline ? !onPhone && (
        <div className="composer-hint">
          现在是离线演示，回答只是占位内容。
          <button type="button" className="text-button" onClick={() => onOpenSettings('model')}>接入真正的模型</button>
        </div>
      ) : !disclosure && <Hint id="composer.sources" className="composer-hint">完整的回答才会保存成可以分叉、可以分析的来源</Hint>)}
      {!onPhone && disclosure && !disclosure.local && !generating && <div className="intent-status">
        <button type="button" className="intent-disclosure" title={disclosure.note}
          aria-label={disclosure.note + ' 打开设置'} onClick={() => onOpenSettings('intent')}>
          回答后预测一次 · 可能收费
        </button>
      </div>}
      {!generating && mode}
      </div>
      {!onPhone && summaryNote && <div className="composer-hint">{summaryNote}
        <button type="button" className="text-button" onClick={() => onOpenSettings('model')}>查看分配</button>
      </div>}
      </>}
      {branch && mode}
    </div>
  );
});
