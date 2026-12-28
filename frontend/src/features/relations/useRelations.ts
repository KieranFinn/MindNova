import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText, findRelations } from '../../shared/api';
import type { ConversationNode, RelationPreview, SearchOrder } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';

export interface Search {
  regionId: string;
  order: SearchOrder;
  /** 从哪个节点出发；空就是看整个区域。 */
  focusId: string | null;
  preview: RelationPreview | null;
  error: string;
  /** 找的时候区域里聊到了哪里，之后又聊了就不准了。 */
  seen: string;
}

/** 寻找联系：只在本机比对原话，不调模型。关掉、换区域，没算完的就不算了。 */
export function useRelations(regionId: string | null, nodes: Record<string, ConversationNode>) {
  const [revision, setRevision] = useState(0);
  const onChange = useEvent(() => setRevision((value) => value + 1));
  const [stored, setSearch] = useState<Search | null>(null);
  const running = useRef<AbortController | null>(null);
  // 只在查找或核对旧结果时排序。同一批节点只算一次，拖动位置不影响版本。
  const version = useMemo(() => {
    let value: string | undefined;
    return () => value ??= JSON.stringify(Object.values(nodes)
      .map(node => [node.id, node.title, node.virtual, node.rounds]).sort());
  }, [nodes]);
  const search = stored?.regionId === regionId ? stored : null;

  const close = useEvent(() => {
    running.current?.abort();
    running.current = null;
    setSearch(null);
  });
  useEffect(() => close, [regionId, close]);

  const find = useEvent(async (focusId: string | null, order: SearchOrder = 'local') => {
    if (!regionId) return;
    running.current?.abort();
    const mine = new AbortController();
    running.current = mine;
    const started: Search = { regionId, focusId, order, preview: null, error: '', seen: version() };
    setSearch(started);
    try {
      const preview = await findRelations(regionId, focusId, mine.signal, 0, order);
      if (!mine.signal.aborted) setSearch({ ...started, preview });
    } catch (error) {
      if (!mine.signal.aborted) setSearch({ ...started, error: errorText(error, '没有找成') });
    }
  });

  return { search, stale: Boolean(search?.preview) && search?.seen !== version(), find, close, revision, onChange };
}
