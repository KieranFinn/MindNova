import { useEffect, useRef, useState } from 'react';
import { adoptCapsule, createCapsule, deleteCapsule, getCapsules } from '../shared/api';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';

/** 灵感胶囊：不属于任何区域的临时对话，顺序和数量由后端管。 */
export function useCapsules() {
  const [capsules, setCapsules] = useState<ConversationNode[]>([]);
  const changes = useRef(0);

  /** 读不到就保持原样，下次再读。读的途中又改过，这份就旧了，重读一次。 */
  const refresh = useEvent(async (): Promise<void> => {
    const started = changes.current;
    try {
      const list = await getCapsules();
      if (changes.current !== started) return refresh();
      setCapsules(list);
    } catch {
      return;
    }
  });
  useEffect(() => { void refresh(); }, [refresh]);

  const change = (next: (current: ConversationNode[]) => ConversationNode[]) => {
    changes.current += 1;
    setCapsules(next);
  };
  const without = (id: string) => change((current) => current.filter((item) => item.id !== id));

  const add = useEvent(async (title: string) => {
    const capsule = await createCapsule(title);
    change((current) => [capsule, ...current]);
    void refresh(); // 看看谁被顶掉了
    return capsule;
  });
  const remove = useEvent(async (capsule: ConversationNode) => {
    await deleteCapsule(capsule.id);
    without(capsule.id);
  });
  /** 放进区域，返回变成的那个节点。 */
  const adopt = useEvent(async (capsule: ConversationNode, regionId: string, place?: { x: number; y: number }) => {
    const node = await adoptCapsule(capsule.id, regionId, place);
    without(capsule.id);
    return { ...node, rounds: capsule.rounds };
  });

  return { capsules, refresh, add, remove, adopt };
}
