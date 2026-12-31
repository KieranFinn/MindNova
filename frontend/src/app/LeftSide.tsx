import { TaskCenter } from './TaskCenter';
import { CapsuleList } from '../features/capsule/CapsuleList';
import { NodeTree } from '../features/region/NodeTree';
import { RegionList } from '../features/region/RegionList';
import { UpdateNotice } from '../features/update/UpdateNotice';
import { Sidebar } from './Sidebar';
import { ChatPicker } from '../features/settings/ChatPicker';
import type { AppModel } from './useApp';

/** 左栏：研究区域、灵感胶囊、思维脉络。 */
export function LeftSide({ app }: { app: AppModel }) {
  const { activeRegion, activeRegionId, activeNodeId, drag, generating, settings, workspace } = app;
  return (
    <Sidebar
      drawer={app.drawer}
      modelPicker={<ChatPicker settings={settings} manage={() => app.setSettingsOpen('model')}
        saved={next => app.setSettings(old => ({ ...next, localIntent:old?.localIntent ?? next.localIntent }))}
        label={!settings ? (app.retrySettings ? '读取失败' : '正在读取…') : app.needsModel ? '连接模型' : settings.provider !== 'fake' ? settings.model :
          Object.values(settings.taskModels ?? {}).some((task) => task.provider === 'openai') ? '离线对话 · 任务另配' : '离线演示'} />}
      onOpenSettings={() => app.setSettingsOpen(true)}
      onClose={() => app.setDrawer(null)}
      notice={(
        <>
          <TaskCenter app={app} />
          <UpdateNotice update={app.update} />
          {app.composer.unsentCount > 0 && (
            <button className="unsent-link" onClick={() => app.composer.setFinding(true)}>
              未发送的草稿 · {app.composer.unsentCount}
            </button>
          )}
        </>
      )}
    >
      <RegionList
        regions={app.regions}
        activeRegionId={activeRegionId}
        loading={workspace.regionsLoading}
        error={workspace.regionError}
        createRequest={app.createRequest}
        drag={drag}
        onRetry={workspace.load}
        onSelect={workspace.openRegion}
        onCreate={async (name) => {
          workspace.addRegion(name);
          app.composer.focus();
        }}
        onRename={workspace.renameRegion}
        onDelete={(region) => app.removal.setDeletion({ type: 'region', region })}
        onExport={(region) => void app.exportFile(region.id)}
      />
      <CapsuleList
        capsules={app.capsules}
        inspiration={app.inspiration}
        actions={app.actions}
        activeNodeId={activeNodeId}
        generating={generating}
        drag={drag}
        waiting={!settings}
        retrySettings={app.retrySettings}
        onAsk={app.needsModel ? async () => { app.setSettingsOpen('model'); return false; } : app.capsuleFlow.ask}
        onRecall={app.capsuleFlow.recall}
        onOpen={app.openCapsule}
        onDelete={(capsule) => app.removal.setDeletion({ type: 'capsule', capsule })}
      />
      {activeRegion && (
        <NodeTree
          key={activeRegion.id}
          nodes={app.nodes}
          actions={app.actions}
          regionId={activeRegion.id}
          drag={drag}
          rootNodeId={activeRegion.rootNodeId}
          activeNodeId={activeNodeId}
          generating={generating}
          onRootAction={app.setRootAction}
          onSelect={app.selectPath}
        />
      )}
    </Sidebar>
  );
}
