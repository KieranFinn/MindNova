import { SpaceOverlay } from '../features/space/SpaceOverlay';
import { MessageSearch } from '../features/conversation/MessageSearch';
import { ConfirmTransfer } from '../features/capsule/CapsuleActions';
import { RootDialog } from '../features/region/RootActions';
import { HierarchyDialog, Replay, SettingsDialog } from '../features/panels';
import { useEffect, useState } from 'react';
import { VersionNote } from '../features/update/UpdateNotice';
import { Linger } from '../shared/Linger';
import { DeletionDialog } from './Deletion';
import { MergeDialogs } from './MergeDialogs';
import { Notice, Scrim } from './Overlay';
import { UnsentDrafts } from './UnsentDrafts';
import type { AppModel } from './useApp';

/** 浮在上面的：提示、设置、抽象、融合、回放、确认删除。 */
export function Dialogs({ app }: { app: AppModel }) {
  const { activeRegion, notice, removal, rootAction, workspace } = app;
  const { deletion } = removal;
  const [target, setTarget] = useState<number>();
  useEffect(() => {
    if (!app.replaying) setTarget(undefined);
    const jump = (event: Event) => {
      const entry = (event as CustomEvent<{ regionId: string; seq: number }>).detail;
      if (entry?.regionId === activeRegion?.id && Number.isSafeInteger(entry?.seq)) {
        setTarget(entry.seq);
        app.setReplaying(true);
      }
    };
    window.addEventListener('mindnova:replay', jump);
    return () => window.removeEventListener('mindnova:replay', jump);
  }, [activeRegion?.id, app.setReplaying, app.replaying]);
  const { transfer, confirmTransfer, cancelTransfer } = app.capsuleFlow;
  const abstract = app.settings?.taskModels?.abstract ?? app.settings;
  return (
    <>
      <SpaceOverlay app={app} />
      {app.search && <MessageSearch scope={app.search} current={app.activeNode} search={app.openSearch}
        close={() => app.setSearch(undefined)} choose={app.jumpToHit} />}
      <Linger>{app.drawer && <Scrim onClose={() => app.setDrawer(null)} />}</Linger>
      <Linger>{notice && <Notice text={notice} onClose={() => app.setNotice('')}
        onFind={app.composer.unsentCount ? () => { app.setNotice(''); app.composer.setFinding(true); } : undefined} />}</Linger>
      <Linger>
        {app.composer.finding && <UnsentDrafts unsent={app.composer.unsent}
          discard={app.composer.discard} setFinding={app.composer.setFinding} />}
      </Linger>
      <Linger>
        {transfer && <ConfirmTransfer title={transfer.capsule.title}
          name={app.regions.find((item) => item.id === transfer.regionId)?.name}
          onClose={cancelTransfer} onConfirm={confirmTransfer} />}
      </Linger>
      <Linger>
        {app.settingsOpen && (
          <SettingsDialog settings={app.settings} retrySettings={app.retrySettings} onSaved={app.setSettings} onClean={removal.clean}
            focus={typeof app.settingsOpen === 'string' ? app.settingsOpen : undefined} onClose={() => app.setSettingsOpen(false)}>
            <VersionNote update={app.update} />
          </SettingsDialog>
        )}
      </Linger>
      <Linger>
        {rootAction && activeRegion && (rootAction === 'organize' ?
          <HierarchyDialog key={'organize:' + activeRegion.id} regionId={activeRegion.id} nodes={app.nodes}
            onChange={app.relations.onChange} onClose={() => app.setRootAction(null)}
            onAbstract={() => app.setRootAction('abstract')} />
          : <RootDialog
            key={activeRegion.id}
            action={rootAction}
            onOrganize={() => app.setRootAction('organize')}
            region={activeRegion}
            nodes={app.nodes}
            model={abstract}
            retrySettings={app.retrySettings}
            onRefresh={workspace.refresh}
            hint={app.intentEngine.nameHint}
            onAdd={(region,title) => {
              const {root,ready} = workspace.addRoot(region,title);
              app.intentEngine.startThought(root,ready);
            }}
            onAdopt={workspace.adopt}
            onClose={() => app.setRootAction(null)}
          />
        )}
      </Linger>
      <MergeDialogs merging={app.merging} onExtend={workspace.extend} onExtended={app.startAt} />
      <Linger>
        {app.replaying && activeRegion && (
          <Replay
            target={target} key={`${activeRegion.id}:${target ?? 0}`}
            regionId={activeRegion.id}
            regionName={activeRegion.name}
            present={app.nodes}
            onOpen={app.openNode}
            onClose={() => app.setReplaying(false)}
          />
        )}
      </Linger>
      <Linger>
        {deletion && (
          <DeletionDialog target={deletion} onConfirm={() => void removal.confirm(deletion)} onClose={() => removal.setDeletion(null)} />
        )}
      </Linger>
    </>
  );
}
