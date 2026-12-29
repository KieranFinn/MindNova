import { useCallback, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useTravel } from '../../shared/useTravel';

type Props = { label: string; children: (full: boolean, toggle: () => void) => ReactNode };

/** 同一容器进入浏览器顶层。切换时不卸载画布，不移动 iframe，不丢表单和播放状态。 */
export function useExpansion(label: string) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [occupied, reserve] = useState(0);
  const [failed, fail] = useState(false);
  const full = occupied > 0;
  const capture = useTravel(dialog, full);
  const change = useCallback((expand: boolean) => {
    const panel = dialog.current;
    if (!panel || panel.matches(':modal') === expand) return;
    capture();
    if (expand) {
      const previous = Math.max(1, panel.offsetHeight);
      panel.removeAttribute('open');
      try {
        panel.showModal();
        reserve(previous);
        fail(false);
      } catch {
        panel.setAttribute('open', '');
        fail(true);
      }
    } else {
      panel.close();
      panel.setAttribute('open', '');
      reserve(0);
    }
    const trigger = panel.querySelector<HTMLElement>(
      !expand && panel.querySelector('.figure-body[data-extras="false"] [data-expand].figure-extra') ? '.figure-more' : '[data-expand]');
    trigger?.focus({ preventScroll: true });
  }, [capture]);
  const leave = useCallback(() => change(false), [change]);
  const props = {
    ref: dialog, open: true, 'aria-label': label, role: full ? 'dialog' : 'group',
    onCancel: (event: SyntheticEvent) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      leave();
    },
  };
  return { props, full, occupied, leave, toggle: () => change(!full), failed };
}

export function Viewport({ label, children }: Props) {
  const { props, full, occupied, toggle, failed } = useExpansion(label);
  return <div style={full ? { height: occupied } : undefined}>
    <dialog {...props} className={full ? 'figure-sheet' : 'figure-inline'}>
      {failed && <p role="status">窗口暂时不能展开。</p>}
      {children(full, toggle)}
    </dialog>
  </div>;
}
