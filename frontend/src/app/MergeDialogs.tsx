import { ExtendDialog } from '../features/merge/ExtendDialog';
import { MergeDialog } from '../features/merge/MergeDialog';
import { PartnerDialog } from '../features/merge/PartnerDialog';
import { Linger } from '../shared/Linger';
import type { useMerge } from './useMerge';
import type { Workspace } from './useWorkspace';

interface MergeDialogsProps {
  merging: ReturnType<typeof useMerge>;
  onExtend: Workspace['extend'];
  /** 新分支建好的那一刻：草稿放进去，打开它。 */
  onExtended: (nodeId: string, draft: string) => void;
}

/** 融合和延伸用到的三个窗口：选另一个节点、挑内容、定下从哪继续。 */
export function MergeDialogs({ merging, onExtend, onExtended }: MergeDialogsProps) {
  const { nodes, partnerFor, setPartnerFor, session, extending, setExtending } = merging;
  return (
    <>
      <Linger>
        {partnerFor && (
          <PartnerDialog
            node={nodes[partnerFor.id] ?? partnerFor}
            nodes={Object.values(nodes)}
            why={(node) => merging.why(node.id)}
            onChoose={(partnerId, action) => merging.meet(partnerFor.id, partnerId, action)}
            onClose={() => setPartnerFor(null)}
          />
        )}
      </Linger>
      <Linger>
        {session && (
          <MergeDialog
            session={session}
            onPick={merging.pick}
            onQuestion={merging.setQuestion}
            onLoad={merging.reload}
            onGenerate={() => void merging.generate()}
            onClose={merging.closeSession}
          />
        )}
      </Linger>
      <Linger>
        {extending && (
          <ExtendDialog
            key={JSON.stringify(extending.map(node => [node.regionId, node.id]))}
            source={extending[0]}
            target={extending[1]}
            onSwap={() => setExtending([extending[1], extending[0]])}
            onExtend={(target, answerId, source, title, draft) => {
              setExtending(null);
              const added = onExtend({ nodeId: target.id, messageId: answerId }, title, source.id);
              if (added) onExtended(added.child.id, draft);
            }}
            onClose={() => setExtending(null)}
          />
        )}
      </Linger>
    </>
  );
}
