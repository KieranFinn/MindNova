import { useState } from 'react';
import { errorText } from '../../shared/api';
import { TITLE_LIMIT } from '../../shared/text';

interface BranchFormProps {
  defaultTitle: string;
  onCreate: (title: string) => Promise<void>;
  onDone: () => void;
}

export function BranchForm({ defaultTitle, onCreate, onDone }: BranchFormProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  return (
    <form
      className="branch-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!title.trim() || saving) return;
        setSaving(true);
        setError('');
        try {
          await onCreate(title.trim());
          onDone();
        } catch (cause) {
          setError(errorText(cause, '分支创建失败'));
          setSaving(false);
        }
      }}
    >
      <input
        aria-label="分支标题"
        value={title}
        maxLength={TITLE_LIMIT}
        autoFocus
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTitle(event.target.value)}
      />
      <button className="button primary" disabled={saving || !title.trim()} aria-busy={saving}>{saving ? '创建中…' : '创建分支'}</button>
      <button type="button" className="text-button" onClick={onDone}>取消</button>
      {error && <span className="error-text">{error}</span>}
    </form>
  );
}
