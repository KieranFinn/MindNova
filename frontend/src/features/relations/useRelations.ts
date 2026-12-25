import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText, findRelations } from '../../shared/api';
import type { ConversationNode, RelationPreview } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';

export interface Search {
  regionId: string;
  /** 从哪个节点出发；空就是看整个区域。 */
  focusId: string | null;
  preview: RelationPreview | null;
  error: string;
  /** 找的时候区域里聊到了哪里，之后又聊了就不准了。 */
  seen: string;
}

/** 哪些节点、各聊了几轮。拖动、改名不影响找到的内容。 */
const talked = (nodes: Record<string, ConversationNode>) =>
  Object.values(nodes).map((node) => `${node.id}${node.virtual ? '?' : ''}${node.rounds}`).sort().join();

/** 寻找联系：只在本机比对原话，不调模型。关掉、换区域，没算完的就不算了。 */
export function useRelations(regionId: string | null, nodes: Record<string, ConversationNode>) {
  const [stored, setSearch] = useState<Search | null>(null);
  const running = useRef<AbortController | null>(null);
  const now = useMemo(() => talked(nodes), [nodes]);
  const search = stored?.regionId === regionId ? stored : null;

  const close = useEvent(() => {
    running.current?.abort();
    running.current = null;
    setSearch(null);
  });
  useEffect(() => close, [regionId, close]);

  const find = useEvent(async (focusId: string | null) => {
    if (!regionId) return;
    running.current?.abort();
    const mine = new AbortController();
    running.current = mine;
    const started: Search = { regionId, focusId, preview: null, error: '', seen: now };
    setSearch(started);
    try {
      const preview = await findRelations(regionId, focusId, mine.signal);
      if (!mine.signal.aborted) setSearch({ ...started, preview });
    } catch (error) {
      if (!mine.signal.aborted) setSearch({ ...started, error: errorText(error, '没有找成') });
    }
  });

  return { search, stale: Boolean(search?.preview) && search?.seen !== now, find, close };
}
