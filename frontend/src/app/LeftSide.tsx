import { CapsuleList } from '../features/capsule/CapsuleList';
import { NodeTree } from '../features/region/NodeTree';
import { RegionList } from '../features/region/RegionList';
import { UpdateNotice } from '../features/update/UpdateNotice';
import { Sidebar } from './Sidebar';
import type { AppModel } from './useApp';

/** 左栏：研究区域、灵感胶囊、探索路径。 */
export function LeftSide({ app }: { app: AppModel }) {
  const { activeRegion, activeRegionId, activeNodeId, drag, generating, settings, workspace } = app;
  return (
    <Sidebar
      open={app.drawer === 'left'}
      modelLabel={!settings ? '' : settings.provider === 'fake' ? '离线演示' : settings.model}
      onOpenSettings={() => app.setSettingsOpen(true)}
      onClose={() => app.setDrawer(null)}
      notice={<UpdateNotice update={app.update} />}
    >
      <RegionList
        regions={app.regions}
        activeRegionId={activeRegionId}
        loading={workspace.regionsLoading}
        error={workspace.regionError}
        createRequest={app.createRequest}
        drag={drag}
        reporting={Boolean(activeRegionId && app.reporting.reports[activeRegionId]?.generating)}
        onRetry={workspace.load}
        onSelect={workspace.openRegion}
        onCreate={async (name) => {
          workspace.addRegion(name);
          app.composer.focus();
        }}
        onRename={workspace.renameRegion}
        onDelete={(region) => app.removal.setDeletion({ type: 'region', region })}
        onExport={(region) => void app.exportFile(region.id)}
        onReport={() => app.showPanel('report')}
      />
      <CapsuleList
        capsules={app.capsules}
        activeNodeId={activeNodeId}
        generating={generating}
        drag={drag}
        onAsk={app.capsuleFlow.ask}
        onOpen={app.openCapsule}
        onDelete={(capsule) => app.removal.setDeletion({ type: 'capsule', capsule })}
      />
      {activeRegion && (
        <NodeTree
          key={activeRegion.id}
          nodes={app.nodes}
          rootNodeId={activeRegion.rootNodeId}
          activeNodeId={activeNodeId}
          generating={generating}
          onRootAction={app.setRootAction}
          onSelect={app.selectPath}
          onRename={workspace.renameNode}
          onDelete={app.removal.askNode}
        />
      )}
    </Sidebar>
  );
}
