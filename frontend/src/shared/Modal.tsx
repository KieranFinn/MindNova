import { useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';
import { useLeaving } from './Linger';

interface ModalProps {
  title: string;
  role?: 'dialog' | 'alertdialog';
  busy?: boolean;
  /** 内容多的，放宽一些。 */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** 全屏回放与普通弹窗共用原生模态层。关掉里面的全屏图示时，不把外层也关掉。 */
export function useModalLayer(onClose: () => void, busy = false) {
  const dialog = useRef<HTMLDialogElement>(null);
  const leaving = useLeaving();

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    // 对话框打开前浏览器会忽略输入框的 autoFocus。
    element?.querySelector<HTMLElement>('[data-modal-focus]:not(:disabled)')?.focus({preventScroll:true});
    return () => element?.close();
  }, []);
  // 退场的那一小会儿已经不算对话框了：背后马上能点，画面还在淡出
  useLayoutEffect(() => {
    if (!dialog.current) return;
    dialog.current.inert = leaving;
    if (leaving) dialog.current.close();
  }, [leaving]);
  const props = {
    ref: dialog,
    'aria-hidden': leaving || undefined,
    onCancel: (event: SyntheticEvent) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!busy) onClose();
    },
    onClose: (event: SyntheticEvent) => {
      if (event.target === event.currentTarget && !leaving && !dialog.current?.open) onClose();
    },
  };
  return { props, leaving };
}

export function Modal({ title, role = 'dialog', busy = false, wide = false, onClose, children }: ModalProps) {
  const pressedOutside = useRef(false);
  const { props, leaving } = useModalLayer(onClose, busy);

  return (
    <dialog
      {...props}
      className={['modal', wide && 'wide', leaving && 'leaving'].filter(Boolean).join(' ')}
      role={role}
      aria-label={title}
      // 按下和松开都在外面才算“点了外面”；在输入框里拖选文字、松手时滑出去，不能把填到一半的内容关掉
      onMouseDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (event.target === event.currentTarget && pressedOutside.current && !busy) onClose(); }}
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
