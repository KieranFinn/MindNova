import { useState } from 'react';
import { errorText } from '../../shared/api';
import { isComposingKey } from '../../shared/keyboard';
import { TITLE_LIMIT } from '../../shared/text';

interface NameFormProps {
  label: string;
  submitLabel: string;
  initial?: string;
  placeholder?: string;
  className?: string;
  buttonClass?: string;
  onSubmit: (name: string) => Promise<void>;
  onDone: () => void;
}

/** 新建和改名共用的一行表单：失败时留在原地并说明原因，不会悄悄丢掉输入。 */
export function NameForm({
  label, submitLabel, initial = '', placeholder, className, buttonClass = 'text-button', onSubmit, onDone,
}: NameFormProps) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
        placeholder={placeholder}
        maxLength={Math.max(TITLE_LIMIT, initial.length)}
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event.nativeEvent)) onDone(); }}
      />
      <button className={buttonClass} disabled={busy || !name.trim()} aria-busy={busy}>{busy ? '请稍等…' : submitLabel}</button>
      {error && <span className="error-text" role="alert">{error}</span>}
    </form>
  );
}
