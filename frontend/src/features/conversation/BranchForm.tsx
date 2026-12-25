import { useState } from 'react';
import { TITLE_LIMIT } from '../../shared/text';

interface BranchFormProps {
  defaultTitle: string;
  onCreate: (title: string) => void;
  onDone: () => void;
}

export function BranchForm({ defaultTitle, onCreate, onDone }: BranchFormProps) {
  const [title, setTitle] = useState(defaultTitle);
  return (
    <form
      className="branch-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        onDone();
        onCreate(title.trim());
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
      <button className="button primary" disabled={!title.trim()}>创建分支</button>
      <button type="button" className="text-button" onClick={onDone}>取消</button>
    </form>
  );
}
