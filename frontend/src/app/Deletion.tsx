import type { ConversationNode, Region } from '../shared/types';
import { DeleteDialog } from '../features/region/DeleteDialog';

export type Deletion =
  | { type: 'region'; region: Region }
  | { type: 'node'; node: ConversationNode; subtree: Set<string> }
  | { type: 'capsule'; capsule: ConversationNode };

interface DeletionDialogProps {
  target: Deletion;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

function describe(target: Deletion): { title: string; name: string; impact: string } {
  switch (target.type) {
    case 'region':
      return {
        title: '删除研究区域', name: target.region.name,
        impact: '区域里的全部节点、对话、知识卡和报告都会删除。想留底的话，可以先导出。',
      };
    case 'node':
      return {
        title: '删除节点和它的分支', name: target.node.title,
        impact: `将删除它和所有后代，共 ${target.subtree.size} 个节点，连同里面的对话和知识卡。演化回放里只留下标题。别的分支不受影响。`,
      };
    case 'capsule':
      return { title: '删除灵感胶囊', name: target.capsule.title, impact: '里面的对话会一起删除。想留下的话，先拖进一个区域。' };
  }
}

export function DeletionDialog({ target, onConfirm, onClose }: DeletionDialogProps) {
  return <DeleteDialog {...describe(target)} onConfirm={onConfirm} onClose={onClose} />;
}
