import { Modal } from '../../shared/Modal';

interface DeleteDialogProps {
  title: string;
  name: string;
  impact: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** 删除不能撤销，所以先说清会删掉多少，再让人确认。确认了马上收走，没删成会退回来并说明原因。 */
export function DeleteDialog({ title, name, impact, onConfirm, onClose }: DeleteDialogProps) {
  return (
    <Modal title={title} role="alertdialog" onClose={onClose}>
      <p>确定删除「{name}」吗？删除后无法恢复。</p>
      <p className="delete-impact">{impact}</p>
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose} autoFocus>取消</button>
        <button
          className="button danger-button"
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          确认删除
        </button>
      </div>
    </Modal>
  );
}
