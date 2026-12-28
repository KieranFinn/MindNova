import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../../shared/api/core';
import { watchStudy } from '../../shared/studySelection';
import { readObservations, readUnits, type Reading, type Units } from '../../shared/api/insightReader';
import type { ConversationNode } from '../../shared/types';

interface Projection {
  scope: string; knowledge?: Units; reading?: Reading; note?: string;
}

export function useKnowledgeReader(node: ConversationNode | undefined) {
  const nodeId = node?.id ?? '';
  const regionId = node?.regionId ?? '';
  const scope = useMemo(() => ({ regionId, nodeId }), [regionId, nodeId]);
  const key = JSON.stringify([regionId, nodeId, node?.adoptionVersion, node?.parentId, node?.sources, node?.lockedBy]);
  const [data, set] = useState<Projection>();
  const [revision, refresh] = useState(0);
  const current = useRef<symbol>();
  const [busy, working] = useState(false);
  const [error, report] = useState('');
  const reload = useCallback(() => refresh(value => value + 1), []);
  useEffect(() => {
    current.current = undefined;
    working(false);
    report('');
    return () => { current.current = undefined; };
  }, [key]);
  useEffect(() => watchStudy(reload, 'mindnova:inspiration', 'focus'), [reload]);
  const [maintenance, tick] = useState(0);
  useEffect(() => {
    if (!scope.nodeId || !scope.regionId || node?.virtual) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let remaining = 4;
    // 一个读者失败不影响提取卡、编辑卡或显示另一种材料。
    const read = () => void Promise.allSettled([readUnits(scope, signal), readObservations(scope, signal)]).then(([a, b]) => {
      if (signal.aborted) return;
      const knowledge = a.status === 'fulfilled' && a.value?.schemaVersion === 1 && Array.isArray(a.value.units)
        ? a.value : undefined;
      const reading = b.status === 'fulfilled' && Array.isArray(b.value?.observations) ? b.value : undefined;
      set({ scope: key, knowledge, reading, note: !knowledge || !reading ? '部分依据暂时无法核对。' : undefined });
      if (knowledge?.maintenancePending && remaining-- > 0) {
        timer = setTimeout(read, 420 * (4 - remaining));
      } else if (remaining < 4) tick(value => value + 1);
    });
    read();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope, key, node?.rounds, node?.virtual, revision]);

  async function change(work: () => Promise<unknown>, inspiration = false) {
    if (current.current) return false;
    const id = Symbol();
    current.current = id;
    working(true);
    report('');
    try {
      await work();
      if (current.current !== id) return false;
      if (inspiration) window.dispatchEvent(new Event('mindnova:inspiration'));
      else reload();
      return true;
    } catch (cause) {
      if (current.current === id) {
        report(errorText(cause, '处理未完成，请核对当前材料。'));
        reload();
      }
      return false;
    } finally {
      if (current.current === id) {
        current.current = undefined;
        working(false);
      }
    }
  }
  const visible = key === data?.scope && !node?.virtual ? data : undefined;
  return { scope, candidates: revision + maintenance, units: visible?.knowledge?.units ?? [], reading: visible?.reading,
    truncated: visible?.knowledge?.truncated, note: visible?.note, error, busy, change, reload };
}

export type Reader = ReturnType<typeof useKnowledgeReader> & {
  navigate: (nodeId: string, messageId?: string) => void;
  readOnly: boolean;
};

export function replayEvidence(regionId: string, seq: number) {
  if (Number.isSafeInteger(seq) && seq > 0) {
    window.dispatchEvent(new CustomEvent('mindnova:replay', { detail: { regionId, seq } }));
  }
}
