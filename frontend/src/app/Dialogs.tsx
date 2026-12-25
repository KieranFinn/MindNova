import { RootDialog } from '../features/region/RootActions';
import { Replay } from '../features/replay/Replay';
import { SettingsDialog } from '../features/settings/SettingsDialog';
import { VersionNote } from '../features/update/UpdateNotice';
import { Linger } from '../shared/Linger';
import { DeletionDialog } from './Deletion';
import { MergeDialogs } from './MergeDialogs';
import { Notice, Scrim } from './Overlay';
import type { AppModel } from './useApp';

/** 浮在上面的：提示、设置、抽象、融合、回放、确认删除。 */
export function Dialogs({ app }: { app: AppModel }) {
  const { activeRegion, notice, removal, rootAction, workspace } = app;
  const { deletion } = removal;
  return (
    <>
      <Linger>{app.drawer && <Scrim onClose={() => app.setDrawer(null)} />}</Linger>
      <Linger>{notice && <Notice text={notice} onClose={() => app.setNotice('')} />}</Linger>
      <Linger>
        {app.settingsOpen && (
          <SettingsDialog settings={app.settings} onSaved={app.setSettings} onClose={() => app.setSettingsOpen(false)}>
            <VersionNote update={app.update} />
          </SettingsDialog>
        )}
      </Linger>
      <Linger>
        {rootAction && activeRegion && (
          <RootDialog
            key={activeRegion.id}
            action={rootAction}
            region={activeRegion}
            nodes={app.nodes}
            offline={app.offline}
            onAdd={workspace.addRoot}
            onAdopt={workspace.adopt}
            onClose={() => app.setRootAction(null)}
          />
        )}
      </Linger>
      <MergeDialogs merging={app.merging} offline={app.offline} onExtend={workspace.extend} onExtended={app.startAt} />
      <Linger duration={320}>
        {app.replaying && activeRegion && (
          <Replay
            key={activeRegion.id}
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
