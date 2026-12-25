import { useCallback, useEffect, useRef, useState, type ReactNode, type RefCallback } from 'react';
import { useHints, type HintId } from './hints';
import { windowShown } from './shell';

/** 露出一大半，又停了这么久，才算真的看见。一闪而过、在屏幕外、藏在抽屉里的都不算。 */
const SEEN_MS = 700;

/**
 * 这段说明现在要不要显示，和挂在它身上的 ref。
 * 进来时定下，这次看的时候一直都在；离开再进来，才按“看过没有”重新决定。
 * exposed：说明写在输入框的底字里时，字没露出来就不算看见。
 */
export function useHint<T extends Element = HTMLElement>(id: HintId, exposed = true): [boolean, RefCallback<T>] {
  const { round, wants, read } = useHints();
  const decided = useRef({ key: '', shown: false });
  const key = `${id}:${round}`;
  if (decided.current.key !== key) decided.current = { key, shown: wants(id) };
  const { shown } = decided.current;

  const [element, setElement] = useState<T | null>(null);
  useEffect(() => {
    if (!element || !shown || !exposed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.intersectionRatio >= 0.6) timer = setTimeout(() => { if (windowShown()) read(id); }, SEEN_MS);
    }, { threshold: [0, 0.6] });
    watch.observe(element);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [element, shown, exposed, id, read]);
  return [shown, useCallback((next: T | null) => setElement(next), [])];
}

/** 指着按钮才冒出来的解释。人自己要看的，看几次都行；只有“永不”时才不给。 */
export function useTip(): (text: string) => string | undefined {
  const quiet = useHints((state) => state.mode === 'never');
  return (text) => (quiet ? undefined : text);
}

interface HintProps {
  id: HintId;
  className?: string;
  /** 夹在一句话里的用 span，单独成段的用 p。 */
  inline?: boolean;
  children: ReactNode;
}

/** 说明文字都用它来写，显不显示由设置里的“说明文字”决定。 */
export function Hint({ id, className, inline = false, children }: HintProps) {
  const [shown, ref] = useHint(id);
  if (!shown) return null;
  return inline
    ? <span ref={ref} className={className} data-hint={id}>{children}</span>
    : <p ref={ref} className={className} data-hint={id}>{children}</p>;
}
