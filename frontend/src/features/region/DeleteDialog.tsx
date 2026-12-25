import { useState } from 'react';
import { errorText } from '../../shared/api';
import { Modal } from '../../shared/Modal';

interface DeleteDialogProps {
  title: string;
  name: string;
  impact: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** 删除不能撤销，所以先说清会删掉多少，再让人确认。 */
export function DeleteDialog({ title, name, impact, onConfirm, onClose }: DeleteDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return (
    <Modal title={title} role="alertdialog" busy={busy} onClose={onClose}>
      <p>确定删除「{name}」吗？删除后无法恢复。</p>
      <p className="delete-impact">{impact}</p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose} disabled={busy} autoFocus>取消</button>
        <button
          className="button danger-button"
          disabled={busy}
          aria-busy={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await onConfirm();
              onClose();
            } catch (cause) {
              setError(errorText(cause, '删除失败'));
              setBusy(false);
            }
          }}
        >
          {busy ? '删除中…' : '确认删除'}
        </button>
      </div>
    </Modal>
  );
}
