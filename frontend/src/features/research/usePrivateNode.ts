import { useEffect, useState } from 'react';
import { ApiError } from '../../shared/api/core';
import { readPrivateNode, type PrivateNode } from '../../shared/api/research';
import { canReadResearch } from '../../shared/shell';
import type { ConversationNode } from '../../shared/types';

interface Result {
  key: string;
  page?: PrivateNode;
  failed?: boolean;
}

/** 正文只在当前阅读视图的内存中。禁止转成 Message，以免进入上下文、自动加工、导出或回放。 */
export function usePrivateNode(node: ConversationNode, active: boolean, reading: boolean) {
  const {id, regionId} = node;
  const [value, save] = useState<Result>();
  const [revision, reload] = useState(0);
  const enabled = active && node.researchCount != null && canReadResearch();
  const key = JSON.stringify([regionId, id, revision]);
  const refresh = () => reload(n => n + 1);
  const result = enabled && value?.key === key ? value : undefined;
  // 已有对话时按需读取。原地切回对话保留阅读现场，换节点立即清空。
  const wanted = enabled && (reading || !!result);
  useEffect(() => {
    save(undefined);
    if (!wanted) return;
    const task = new AbortController();
    const changed = () => { task.abort(); refresh(); };
    window.addEventListener('mindnova:research-change', changed);
    readPrivateNode(regionId, id, task.signal).then(result => {
      if (task.signal.aborted) return;
      if (result?.linked === false) return save({key});
      if (result?.linked !== true || result.regionId !== regionId || result.nodeId !== id ||
          !result.streamId || !Array.isArray(result.items) || !Array.isArray(result.sources) ||
          !Array.isArray(result.children) || typeof result.summary !== 'string') {
        save({key, failed: true});
        return;
      }
      save({key, page: result});
    }).catch(error => {
      if (!task.signal.aborted) save({key, failed: !(error instanceof ApiError && error.status === 404)});
    });
    return () => {
      task.abort();
      window.removeEventListener('mindnova:research-change', changed);
    };
  }, [key, wanted, regionId, id]);
  const available = enabled && (!result || !!result.page || !!result.failed);
  return {available, page: result?.page, failed: result?.failed, pending: wanted && !result, refresh};
}
