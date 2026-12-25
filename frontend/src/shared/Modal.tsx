import { useEffect, useRef, type ReactNode } from 'react';

interface ModalProps {
  title: string;
  role?: 'dialog' | 'alertdialog';
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** 用浏览器自带的 dialog：焦点不会跑到背后、Esc 关闭、背后点不到，都不用自己写。 */
export function Modal({ title, role = 'dialog', busy = false, onClose, children }: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    // 对话框打开前浏览器会忽略输入框的 autoFocus。
    element?.querySelector<HTMLInputElement>('input[data-modal-focus]')?.focus();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="modal"
      role={role}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => { if (!dialog.current?.open) onClose(); }}
      // 按下和松开都在外面才算“点了外面”；在输入框里拖选文字、松手时滑出去，不能把填到一半的内容关掉
      onMouseDown={(event) => { pressedOutside.current = event.target === dialog.current; }}
      onClick={(event) => { if (event.target === dialog.current && pressedOutside.current && !busy) onClose(); }}
    >
      <div className="modal-body">
        <div className="modal-title">
          <h2>{title}</h2>
          {role === 'dialog' && <button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={`关闭${title}`}>×</button>}
        </div>
        {children}
      </div>
    </dialog>
  );
}
