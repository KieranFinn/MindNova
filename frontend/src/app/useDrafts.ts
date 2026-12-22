import { useCallback, useEffect, useState } from 'react';

const KEY = 'deep_mind_hybrid_drafts';

function read(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** 每个节点一份没发出去的草稿，刷新页面也不丢。 */
export function useDrafts() {
  const [drafts, setDrafts] = useState(read);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(drafts));
    } catch {
      // 浏览器存满了就只留在内存里，不影响继续打字
    }
  }, [drafts]);

  const setDraft = useCallback((nodeId: string, text: string) => {
    setDrafts((current) => {
      const next = { ...current };
      if (text) next[nodeId] = text;
      else delete next[nodeId];
      return next;
    });
  }, []);

  const dropDrafts = useCallback((nodeIds: Iterable<string>) => {
    const gone = new Set(nodeIds);
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !gone.has(id))));
  }, []);

  return { drafts, setDraft, dropDrafts };
}
