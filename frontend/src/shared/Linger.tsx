import { Fragment, createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { calm, timing } from './motion';

const Leaving = createContext(false);

/** React 18 还不支持直接传入 inert。只在交互状态变化时写入，避免重复打断焦点。 */
const block = (el: HTMLElement | null) => { if (el) el.inert = true; };
const allow = (el: HTMLElement | null) => { if (el) el.inert = false; };
export const inertRef = (blocked: boolean) => blocked ? block : allow;

/** 自己是不是正在退场。 */
export const useLeaving = () => useContext(Leaving);

/** 折叠、弹层与提示共用离场时钟。重新打开会取消本次卸载。 */
export function usePresent(open: boolean, duration: number = timing.quick) {
  const [kept, keep] = useState(open);
  const leaving = !open && kept && duration > 0 && !calm();
  if (open !== kept && !leaving) keep(open);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => keep(false), duration);
    return () => clearTimeout(timer);
  }, [leaving, duration]);
  return open || leaving;
}

/** 弹层再次打开时独立挂载，关闭途中的旧表单不能把状态带到下一次。 */
export function Linger({ children, duration }: { children: ReactNode; duration?: number }) {
  const open = Boolean(children);
  const visible = usePresent(open, duration);
  const last = useRef<ReactNode>(null);
  const [cycle, change] = useState({ open, key: 0 });
  if (cycle.open !== open) change({ open, key: cycle.key + Number(open) });
  if (open || !visible) last.current = children;
  if (!visible) return null;
  return (
    <Leaving.Provider value={!open}>
      <Fragment key={cycle.key}>{last.current}</Fragment>
    </Leaving.Provider>
  );
}
