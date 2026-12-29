import { useEffect, useLayoutEffect, useState } from 'react';
import { calm } from '../../shared/motion';
import { isCreating } from '../../shared/pending';
import { advance, growsFrom } from './stage';
import { stageBudget } from './growth';
import { REST, timeStage } from './stageClock';
import type { Topic } from './layout';
import type { Wire } from '../views/projection';

// 进入局部图或换视图时，只接住正在新建的节点。不重播刚刚在另一张画布出现过的卡片。
const seen = new Set<string>();
export function useStage(nodes: Record<string, Topic>, cast: string, landedId: string | null, glide: number,
  fresh = false, wires?: Wire[]) {
  // 画出来之前就要知道谁是新来的，否则第一帧会先闪一下
  const beat = calm() ? 0 : stageBudget(glide,cast === 'replay');
  const [stored, setStage] = useState(REST);
  let stage = stored;
  if (stored.nodes !== nodes || stored.cast !== cast || (Number.isFinite(stored.next) && stored.beat !== beat)) {
    const next = stored.nodes === nodes && stored.cast === cast ? stored : advance(stored, nodes, cast, landedId);
    if (next !== stored && beat) {
      const initial = stored.cast !== cast || !Object.keys(stored.nodes).length;
      for (const [id,kind] of next.births) {
        if (initial && id !== landedId && !seen.has(id) && (isCreating(id) ||
            fresh && (nodes[id].predicted || !nodes[id].parentId && !cast.startsWith('intent:')))) {
          next.births.set(id, growsFrom(nodes[id],nodes) ? 'grow' :
            Object.values(nodes).some(n=>n.parentId === id && !isCreating(n.id)) ? 'rise' : 'appear');
        }
        if (kind === 'appear' && wires?.some(w=>w.source===id || w.target===id)) next.births.set(id,'grow');
      }
    }
    stage = timeStage(next, stored, performance.now(), beat);
    setStage(stage);
  }
  const expiry = stage.next;
  useLayoutEffect(() => {
    if (cast === 'replay') return;
    for (const id of stage.births.keys()) {
      seen.add(id);
      if (seen.size > 128) seen.delete(seen.values().next().value!);
    }
  }, [stage.births,cast]);
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => {
      const now = Math.max(performance.now(), expiry);
      setStage(current => timeStage(current, current, now, current.beat));
    }, Math.max(0, expiry - performance.now()));
    return () => clearTimeout(timer);
  }, [expiry]);

  return stage;
}
