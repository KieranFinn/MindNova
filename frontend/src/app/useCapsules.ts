import { useEffect, useRef, useState } from 'react';
import { adoptCapsule, createCapsule, deleteCapsule, errorText, getCapsules } from '../shared/api';
import { retainRows } from '../shared/retain';
import { settled } from '../shared/pending';
import type { ConversationNode, Placement } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { newNode } from './drawn';

/** 保留全量胶囊编号，供当前对话、草稿和固定内容关联。最近列表只负责显示。 */
export function useCapsules(onError: (message: string) => void) {
  const [capsules, setCapsules] = useState<ConversationNode[]>([]);
  const changes = useRef(0);
  // 不同节点的回答可能相继完成，旧快照后到时不能把已经显示的新轮次倒回去。
  const reads = useRef({ issued: 0, shown: 0 });

  /** 读不到就保持原样，下次再读。读的途中又改过，这份就旧了，重读一次。 */
  const refresh = useEvent(async (): Promise<void> => {
    await settled();
    const order = ++reads.current.issued;
    const started = changes.current;
    try {
      const list = await getCapsules();
      if (order < reads.current.shown) return;
      reads.current.shown = order;
      if (changes.current !== started) return refresh();
      setCapsules(old => retainRows(old, list));
    } catch {
      return;
    }
  });
  useEffect(() => { void refresh(); }, [refresh]);

  const change = (next: (current: ConversationNode[]) => ConversationNode[]) => {
    changes.current += 1;
    setCapsules(next);
  };
  const take = (capsule: ConversationNode) => change((current) => current.filter((item) => item.id !== capsule.id));
  /** 放回原来的位置。 */
  const putBack = (capsule: ConversationNode) => {
    const after = new Set(capsules.slice(capsules.findIndex((item) => item.id === capsule.id) + 1).map((item) => item.id));
    change((current) => {
      if (current.some((item) => item.id === capsule.id)) return current;
      const at = current.findIndex((item) => after.has(item.id));
      return at < 0 ? [...current, capsule] : [...current.slice(0, at), capsule, ...current.slice(at)];
    });
  };
  const saved = async (work: Promise<unknown>, undo: () => void, fallback: string): Promise<boolean> => {
    try {
      await work;
      return true;
    } catch (error) {
      undo();
      onError(errorText(error, fallback));
      return false;
    } finally {
      changes.current += 1;
    }
  };

  const add = useEvent((title: string) => {
    const capsule = newNode(crypto.randomUUID(), 'capsules', title);
    change((current) => [capsule, ...current]);
    const done = saved(createCapsule(capsule), () => take(capsule), '没记下来，请重试');
    void done.then((ok) => { if (ok) void refresh(); });
    return { capsule, saved: done };
  });
  const remove = useEvent((capsule: ConversationNode) => {
    const back = () => putBack(capsule);
    take(capsule);
    return saved(deleteCapsule(capsule.id), back, `「${capsule.title}」没删掉，请重试`);
  });
  /** 去存“放进区域”。列表里什么时候拿走，由放的人说了算：它还在飞。 */
  const adopt = useEvent((capsule: ConversationNode, regionId: string, place?: { x: number; y: number },
    confirmed?: boolean, placement?: Placement) => {
    const receipt = adoptCapsule(capsule.id, regionId, place, confirmed, placement);
    const done = saved(receipt, () => {
      putBack(capsule);
      void refresh();
    }, '没放进去，请重试');
    return { saved: done, receipt, take: () => take(capsule) };
  });

  const restore = useEvent((capsule: ConversationNode) => {
    change((current) => [capsule, ...current.filter((item) => item.id !== capsule.id)]);
    void refresh();
  });
  /** 查找正文不更新活跃时间、不把早期记录推回最近列表。 */
  const matchOwner = useEvent((node:ConversationNode) => {
    const known = capsules.some(item=>item.id===node.id);
    if (node.regionId==='capsules') {
      if (known) change(list=>list.map(item=>item.id===node.id ? node : item));
      else {
        change(list=>[...list,node]);
        void refresh();
      }
    } else if (known) take(node);
  });
  return { capsules, refresh, add, remove, adopt, restore, matchOwner };
}
