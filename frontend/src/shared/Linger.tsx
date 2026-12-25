import { Fragment, createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { calm } from './motion';

const Leaving = createContext(false);

/** 自己是不是正在退场。 */
export const useLeaving = () => useContext(Leaving);

/**
 * 里面的东西被拿掉之后，再留一小会儿，让它自己退场。
 * 退场到一半又打开的，算新的一次，从头登场，不接着用正在退场的那个。
 */
export function Linger({ children, duration = 200 }: { children: ReactNode; duration?: number }) {
  const present = Boolean(children);
  const last = useRef<ReactNode>(null);
  const [state, setState] = useState({ present, gone: !present, times: 0 });
  if (present) last.current = children;
  if (state.present !== present) {
    setState({ present, gone: false, times: state.times + (present ? 1 : 0) });
  }

  useEffect(() => {
    if (state.present || state.gone) return;
    const timer = setTimeout(() => {
      last.current = null;
      setState((now) => (now.present ? now : { ...now, gone: true }));
    }, calm() ? 0 : duration);
    return () => clearTimeout(timer);
  }, [state, duration]);

  if (!present && state.gone) return null;
  return (
    <Leaving.Provider value={!present}>
      <Fragment key={state.times}>{present ? children : last.current}</Fragment>
    </Leaving.Provider>
  );
}
