import { useEffect, useState } from 'react';

/** 直接在原操作位置给出短回执，避免为一次复制或引用再弹窗。 */
export function useFeedback<T>() {
  const [result, set] = useState<T>();
  useEffect(() => {
    if (result === undefined) return;
    const timer = setTimeout(() => set(undefined), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  return [result, set] as const;
}
