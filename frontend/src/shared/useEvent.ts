import { useCallback, useLayoutEffect, useRef } from 'react';

/** 身份不变、内容总是最新的回调。传给 memo 组件时，不会让它跟着别处的变化白白重画。 */
export function useEvent<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; });
  return useCallback((...args: Args) => latest.current(...args), []);
}
