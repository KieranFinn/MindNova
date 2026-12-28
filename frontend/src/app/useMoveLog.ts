import { useEffect, useState } from 'react';
import type { MoveRecord } from '../features/space/model';
import { useEvent } from '../shared/useEvent';

const LIMIT = 24;

/** 仅当前会话的移动可以撤销。编号和归属由模型层再次核对，已回收的收纳批次不复用。 */
export function useMoveLog() {
  const [history, setHistory] = useState<MoveRecord[]>([]);
  const [notice, setNotice] = useState<MoveRecord | null>(null);
  const remember = useEvent((item: MoveRecord) => {
    setHistory(list => {
      const prior = item.kind === 'move' ? list : list.filter(earlier => (
        earlier.kind === 'move' ? earlier.change.nodeId : earlier.node.id
      ) !== item.node.id);
      return [...prior.slice(1 - LIMIT), item];
    });
    setNotice(item);
  });
  const dismiss = useEvent(() => setNotice(null));
  const forget = useEvent((item: MoveRecord) => {
    setHistory(list => list.filter(entry => entry !== item));
    setNotice(entry => entry === item ? null : entry);
  });
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismiss, 5400);
    return () => clearTimeout(timer);
  }, [notice, dismiss]);
  return { history, notice, remember, forget, dismiss };
}
export type MoveLog = ReturnType<typeof useMoveLog>;
