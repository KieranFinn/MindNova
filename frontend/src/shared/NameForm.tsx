import { useState } from 'react';
import { errorText } from './api';
import { isComposingKey, isCompletionKey, singlePress } from './keyboard';
import { TITLE_LIMIT } from './text';
import { onPhone } from './shell';

interface NameFormProps {
  label: string;
  submitLabel: string;
  initial?: string;
  placeholder?: string;
  hint?: {text?:string; partial?:boolean};
  className?: string;
  buttonClass?: string;
  cancel?: boolean;
  onSubmit: (name: string) => void | Promise<void>;
  onDone: () => void;
}

/** 新建和改名共用的一行表单：失败时留在原地并说明原因，不会悄悄丢掉输入。 */
export function NameForm({
  label, submitLabel, initial = '', placeholder, hint, className, buttonClass = 'text-button', cancel, onSubmit, onDone,
}: NameFormProps) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const suggestion = onPhone && !name && !hint?.partial && hint?.text;

  return (
    <form
      className={className}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        setError('');
        try {
          await onSubmit(name.trim());
          onDone();
        } catch (cause) {
          setError(errorText(cause, '保存失败'));
          setBusy(false);
        }
      }}
    >
      <input
        aria-label={label}
        data-modal-focus
        value={name}
        placeholder={hint?.text || placeholder}
        maxLength={Math.max(TITLE_LIMIT, initial.length)}
        autoFocus
        onFocus={cancel ? event => event.target.select() : undefined}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (busy || isComposingKey(event.nativeEvent)) return;
          if (event.key === 'Escape') onDone();
          singlePress(event);
          if (!name && hint?.text && isCompletionKey(event.nativeEvent)) {
            event.preventDefault();
            if (!event.repeat && !hint.partial) setName(hint.text.slice(0,TITLE_LIMIT));
          }
        }}
      />
      {suggestion && <button type="button" className="text-button fill-name" disabled={busy}
        aria-label={'补全' + label} onPointerDown={event => event.preventDefault()}
        onClick={event => {
          const field = event.currentTarget.form?.querySelector('input');
          if (field && !field.value) { setName(suggestion.slice(0,TITLE_LIMIT)); field.focus(); }
        }}>补全</button>}
      <button type="submit" className={buttonClass} disabled={busy || !name.trim()} aria-busy={busy}>{busy ? '请稍等…' : submitLabel}</button>
      {cancel && <button type="button" className="text-button" disabled={busy} onClick={onDone}>取消</button>}
      {error && <span className="error-text" role="alert">{error}</span>}
    </form>
  );
}
