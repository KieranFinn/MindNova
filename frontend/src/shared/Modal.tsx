import { useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';
import { useLeaving } from './Linger';
import { onPhone } from './shell';

interface ModalProps {
  title: string;
  role?: 'dialog' | 'alertdialog';
  busy?: boolean;
  /** 内容多的，放宽一些。 */
  wide?: boolean;
  step?: { title: string; back: () => void; label?: string };
  onClose: () => void;
  children: ReactNode;
}

/** 全屏回放与普通弹窗共用原生模态层。关掉里面的全屏图示时，不把外层也关掉。 */
export function useModalLayer(onClose: () => void, busy = false, onBack = onClose) {
  const dialog = useRef<HTMLDialogElement>(null);
  const leaving = useLeaving();

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    // 对话框打开前浏览器会忽略输入框的 autoFocus。
    element?.querySelector<HTMLElement>('[data-modal-focus]:not(:disabled)')?.focus({preventScroll:true});
    // 软键盘收窄可视区时，保持当前输入框可见，不移动后面的会话。
    const followInput = () => {
      const field = element?.ownerDocument.activeElement;
      if (field instanceof HTMLElement && field.matches('input,textarea') && element?.contains(field)) {
        field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    if (onPhone) window.addEventListener('resize', followInput);
    return () => {
      if (onPhone) window.removeEventListener('resize', followInput);
      element?.close();
    };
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
      if (!busy) onBack();
    },
    onClose: (event: SyntheticEvent) => {
      if (event.target === event.currentTarget && !leaving && !dialog.current?.open) onClose();
    },
  };
  return { props, leaving };
}

export function Modal({ title, role = 'dialog', busy = false, wide = false, onClose, step, children }: ModalProps) {
  const pressedOutside = useRef(false);
  const { props, leaving } = useModalLayer(onClose, busy, step?.back);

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
          {step?.label && <button type="button" className="icon-button step-back" disabled={busy}
            aria-label={step.label} onClick={step.back}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m14 5-7 7 7 7" />
            </svg>
          </button>}
          <h2>{step?.title ?? title}</h2>
          {role === 'dialog' && <button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={`关闭${title}`}>×</button>}
        </div>
        {children}
      </div>
    </dialog>
  );
}
