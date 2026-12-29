import { useEvent } from '../shared/useEvent';
import type { Anchor } from '../shared/types';
import type { useComposer } from './useComposer';
import type { Workspace } from './useWorkspace';

interface BranchOptions {
  addChild: Workspace['addChild'];
  composer: Pick<ReturnType<typeof useComposer>, 'setDraft' | 'focus'>;
  openNode: (nodeId: string) => void;
  send: (id: string, text: string) => Promise<void>;
}

/** 从一条回答、或者回答里的一句话分出去，然后停在新分支的输入框里。 */
export function useBranch({ addChild, composer, openNode, send }: BranchOptions) {
  /** 打开刚长出来的分支，可以带着写好的开头，没建成时由草稿入口保留。 */
  const startAt = useEvent((nodeId: string, draft: string | undefined) => {
    if (draft) composer.setDraft(nodeId, draft);
    openNode(nodeId);
    composer.focus();
  });
  // 预览没有可写节点。只有用户明确提交才占用真实编号，并沿同一锚点排队。
  const fromPreview = useEvent((anchor: Anchor, title: string, question: string, sending: boolean) => {
    const added = addChild(anchor, title);
    if (!added) return;
    const id = added.child.id;
    if (sending) composer.setDraft(id, '', question);
    startAt(id, sending ? undefined : question);
    if (sending) void send(id, question);
    return added.child;
  });
  return { startAt, fromPreview };
}
