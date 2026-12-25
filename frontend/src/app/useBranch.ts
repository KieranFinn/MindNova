import { quote, shortTitle } from '../shared/text';
import { useEvent } from '../shared/useEvent';
import type { Anchor } from '../shared/types';
import type { useComposer } from './useComposer';
import type { Workspace } from './useWorkspace';

interface BranchOptions {
  addChild: Workspace['addChild'];
  composer: Pick<ReturnType<typeof useComposer>, 'setDraft' | 'dropDrafts' | 'focus'>;
  openNode: (nodeId: string) => void;
}

/** 从一条回答、或者回答里的一句话分出去，然后停在新分支的输入框里。 */
export function useBranch({ addChild, composer, openNode }: BranchOptions) {
  /** 打开刚长出来的分支，可以带着写好的开头；分支没建成，草稿也不留。 */
  const startAt = useEvent((nodeId: string, draft: string | undefined, saved: Promise<boolean>) => {
    if (draft) composer.setDraft(nodeId, draft);
    openNode(nodeId);
    composer.focus();
    void saved.then((ok) => { if (!ok) composer.dropDrafts([nodeId]); });
  });
  const branch = useEvent((anchor: Anchor, title: string, draft?: string) => {
    const added = addChild(anchor, title);
    if (added) startAt(added.child.id, draft, added.saved);
  });
  const branchText = useEvent((anchor: Anchor, text: string) => branch(anchor, shortTitle(text), quote(text)));
  return { startAt, branch, branchText };
}
