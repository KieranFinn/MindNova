import { useEffect, useMemo, useState } from 'react';
import { DeletionDialog } from './app/Deletion';
import { MergeDialogs } from './app/MergeDialogs';
import { Notice, Scrim } from './app/Overlay';
import { Sidebar } from './app/Sidebar';
import { ToolsPanel } from './app/ToolsPanel';
import { useAsk } from './app/useAsk';
import { useBackAndMenu } from './app/useBackAndMenu';
import { useBranch } from './app/useBranch';
import { useCapsuleFlow } from './app/useCapsuleFlow';
import { useCapsules } from './app/useCapsules';
import { useComposer } from './app/useComposer';
import { useDeletion } from './app/useDeletion';
import { useMerge } from './app/useMerge';
import { useNavigation } from './app/useNavigation';
import { useWorkspace } from './app/useWorkspace';
import { Welcome } from './app/Welcome';
import { KnowledgeCards } from './features/analysis/KnowledgeCards';
import { Report } from './features/analysis/Report';
import { useReports } from './features/analysis/useReports';
import { CapsuleGhost } from './features/capsule/CapsuleGhost';
import { CapsuleList } from './features/capsule/CapsuleList';
import { ConversationPanel } from './features/conversation/ConversationPanel';
import { useMessageStream } from './features/conversation/useMessageStream';
import { GraphCanvas } from './features/graph/GraphCanvas';
import { NodeTree } from './features/region/NodeTree';
import { RegionList } from './features/region/RegionList';
import { RootDialog, type RootAction } from './features/region/RootActions';
import { useRelations } from './features/relations/useRelations';
import { Replay } from './features/replay/Replay';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useModelSettings } from './features/settings/useModelSettings';
import { UpdateNotice, VersionNote } from './features/update/UpdateNotice';
import { useUpdate } from './features/update/useUpdate';
import { errorText, exportRegion } from './shared/api';
import { Linger } from './shared/Linger';
import { tellShell, useWindowDrag } from './shared/shell';
import { rememberedNode, useAppStore } from './shared/store';
import type { Message, PanelSelection } from './shared/types';
import { useEvent } from './shared/useEvent';

const NO_MESSAGES: Message[] = [];

/** 只负责把各块拼起来：数据在各个 use… 里，画面在 features 里。 */
export default function App() {
  const { activeRegionId, activeNodeId, panel, selectNode, selectPanel } = useAppStore();
  const [drawer, setDrawer] = useState<'left' | 'right' | null>(null);
  const [knowledgeSource, setKnowledgeSource] = useState<Message | null>(null);
  const [rootAction, setRootAction] = useState<RootAction | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [createRequest, setCreateRequest] = useState(0);
  const composer = useComposer();
  const { settings, setSettings } = useModelSettings();
  const update = useUpdate();
  const { reports, loadReport, generateReport, cancelReport } = useReports();

  const { highlight, openNode, openCapsule, visit, setOut, comeBack } = useNavigation((nodeId) => {
    setDrawer(null);
    void chat.loadMessages(nodeId);
  });
  const workspace = useWorkspace(openNode, setNotice);
  const { capsules, ...capsuleBox } = useCapsules(setNotice);
  const { regions } = workspace;
  const chat = useMessageStream({
    onSettled: useEvent(() => {
      void workspace.refresh();
      void capsuleBox.refresh();
    }),
    onRejected: composer.giveBack,
  });
  const streaming = Object.values(chat.streams)
    .filter((stream) => stream.status === 'generating').map((stream) => stream.nodeId).sort().join(',');
  const talking = useMemo(() => new Set(streaming.split(',')), [streaming]);
  const merging = useMerge({
    workspace, activeNodeId, generating: talking, openNode, visit, putDraft: composer.setDraft, onError: setNotice,
  });
  const { nodes, writingId } = merging;
  const generating = useMemo(() => (writingId ? new Set([...talking, writingId]) : talking), [talking, writingId]);
  const relations = useRelations(activeRegionId, nodes);
  const ask = useAsk({
    nodes, addChild: workspace.addChild, openNode, send: chat.send,
    onFailed: (childId, anchor, question) => {
      chat.forget([childId]);
      composer.dropDrafts([childId]);
      composer.giveBack(anchor.nodeId, question);
    },
  });

  const activeRegion = regions.find((region) => region.id === activeRegionId);
  const capsule = capsules.find((item) => item.id === activeNodeId);
  const activeNode = activeNodeId ? nodes[activeNodeId] ?? capsule : undefined;

  const selectPath = useEvent((nodeId: string) => {
    openNode(nodeId);
    if (nodes[nodeId]?.virtual) composer.focus();
  });

  /** 离开灵感胶囊时回到区域里上次停的地方。 */
  const homeNode = () => {
    const last = activeRegion && rememberedNode(activeRegion.id);
    return last && nodes[last] ? last : activeRegion?.rootNodeId ?? null;
  };
  const leaveCapsule = useEvent((capsuleId: string) => {
    if (useAppStore.getState().activeNodeId !== capsuleId) return;
    const home = homeNode();
    if (home) openNode(home);
    else selectNode(null);
  });
  const { drag, ...capsuleFlow } = useCapsuleFlow({
    box: capsuleBox, workspace, openCapsule, leaveCapsule, send: chat.send, forget: chat.forget,
  });
  // 拿起胶囊时右栏先换成图谱，才有地方放
  const shownPanel = drag.held && activeRegion ? 'graph' : panel;

  const { startAt, branch, branchText } = useBranch({ addChild: workspace.addChild, composer, openNode });
  const addToDraft = useEvent((text: string) => {
    composer.add(text);
    setDrawer(null);
  });
  const quoteText = useEvent((text: string) => {
    composer.addQuote(text);
    setDrawer(null);
  });
  const sendDraft = useEvent(() => {
    const content = activeNodeId ? composer.drafts[activeNodeId] : '';
    if (!activeNodeId || !content?.trim() || generating.has(activeNodeId)) return;
    composer.setDraft(activeNodeId, '');
    void chat.send(activeNodeId, content);
  });

  const reloadMessages = useEvent(() => { if (activeNodeId) void chat.loadMessages(activeNodeId); });

  const showPanel = useEvent((next: PanelSelection) => {
    if (next === 'report' && panel !== 'report') setOut();
    selectPanel(next);
    setDrawer('right');
  });
  const openKnowledge = useEvent((message: Message) => {
    setKnowledgeSource(message);
    showPanel('knowledge');
  });
  const closeReport = useEvent(() => {
    selectPanel('graph');
    setDrawer(null);
    comeBack((nodeId) => nodeId in nodes);
  });
  const findRelations = useEvent((focusId: string | null) => {
    // 清单里点“重新找”“看整个区域”不算重新出发
    if (!relations.search || (focusId && focusId !== relations.search.focusId)) setOut();
    void relations.find(focusId);
  });
  const closeRelations = useEvent(() => {
    relations.close();
    comeBack((nodeId) => nodeId in nodes);
  });

  const exportFile = useEvent(async (regionId: string) => {
    try {
      await exportRegion(regionId);
    } catch (error) {
      setNotice(errorText(error, '导出失败'));
    }
  });
  const removal = useDeletion({ workspace, capsuleBox, chat, dropDrafts: composer.dropDrafts, leaveCapsule, onError: setNotice });
  const { deletion, setDeletion } = removal;
  /** 收得掉就收掉。 */
  const closing = (open: unknown, close: () => void) => () => {
    if (open) close();
    return Boolean(open);
  };
  useBackAndMenu({
    openSettings: () => setSettingsOpen(true),
    checkUpdate: () => void update.check(),
    newRegion: () => {
      setDrawer('left');
      setCreateRequest((count) => count + 1);
    },
    exportRegion: () => { if (activeRegionId) void exportFile(activeRegionId); },
    showPanel,
    back: [
      closing(deletion, () => setDeletion(null)),
      closing(rootAction, () => setRootAction(null)),
      closing(merging.partnerFor, () => merging.setPartnerFor(null)),
      closing(merging.session, merging.closeSession),
      closing(merging.extending, () => merging.setExtending(null)),
      closing(replaying, () => setReplaying(false)),
      closing(settingsOpen, () => setSettingsOpen(false)),
      closing(drawer, () => setDrawer(null)),
      closing(relations.search, closeRelations),
      closing(activeNode?.parentId, () => openNode(activeNode!.parentId!)),
      closing(capsule && homeNode(), () => openNode(homeNode()!)),
    ],
  });
  useWindowDrag();
  const title = activeRegion?.name ?? '';
  useEffect(() => tellShell({ kind: 'title', text: title }), [title]);

  const openReplay = useEvent(() => setReplaying(true));
  return (
    <div className={`app-shell ${drag.held ? 'dragging' : ''}`}>
      <Sidebar
        open={drawer === 'left'}
        modelLabel={!settings ? '' : settings.provider === 'fake' ? '离线演示' : settings.model}
        onOpenSettings={() => setSettingsOpen(true)}
        onClose={() => setDrawer(null)}
        notice={<UpdateNotice update={update} />}
      >
        <RegionList
          regions={regions}
          activeRegionId={activeRegionId}
          loading={workspace.regionsLoading}
          error={workspace.regionError}
          createRequest={createRequest}
          drag={drag}
          reporting={Boolean(activeRegionId && reports[activeRegionId]?.generating)}
          onRetry={workspace.load}
          onSelect={workspace.openRegion}
          onCreate={async (name) => {
            workspace.addRegion(name);
            composer.focus();
          }}
          onRename={workspace.renameRegion}
          onDelete={(region) => setDeletion({ type: 'region', region })}
          onExport={(region) => void exportFile(region.id)}
          onReport={() => showPanel('report')}
        />
        <CapsuleList
          capsules={capsules}
          activeNodeId={activeNodeId}
          generating={generating}
          drag={drag}
          onAsk={capsuleFlow.ask}
          onOpen={openCapsule}
          onDelete={(item) => setDeletion({ type: 'capsule', capsule: item })}
        />
        {activeRegion && (
          <NodeTree
            key={activeRegion.id}
            nodes={nodes}
            rootNodeId={activeRegion.rootNodeId}
            activeNodeId={activeNodeId}
            generating={generating}
            onRootAction={setRootAction}
            onSelect={selectPath}
            onRename={workspace.renameNode}
            onDelete={removal.askNode}
          />
        )}
      </Sidebar>

      {activeNode ? (
        <ConversationPanel
          node={activeNode}
          nodes={nodes}
          messages={chat.messagesByNode[activeNode.id] ?? NO_MESSAGES}
          stream={chat.streams[activeNode.id]}
          loading={chat.loading[activeNode.id] ?? true}
          loadError={chat.loadErrors[activeNode.id]}
          draft={composer.drafts[activeNode.id] ?? ''}
          highlight={highlight}
          offline={settings?.provider === 'fake'}
          focusRequest={composer.focusRequest}
          onOpenRegions={() => setDrawer('left')}
          onOpenTools={() => setDrawer('right')}
          onOpenSettings={() => setSettingsOpen(true)}
          onNavigate={openNode}
          onConfirmVirtual={workspace.confirmVirtual}
          onDraft={(value) => composer.setDraft(activeNode.id, value)}
          onSend={sendDraft}
          onCancel={() => chat.cancel(activeNode.id)}
          onRetryLast={() => chat.retry(activeNode.id)}
          onRetryLoad={reloadMessages}
          onQuote={quoteText}
          onBranchText={branchText}
          onBranch={branch}
          onAsk={ask}
          onRetry={chat.retry}
          onKnowledge={capsule ? undefined : openKnowledge}
          merge={merging.side}
          capsule={capsule && { regionName: activeRegion?.name, onAdopt: () => capsuleFlow.adopt(capsule, activeRegion!.id).land() }}
        />
      ) : (
        <Welcome
          loading={workspace.nodesLoading || (workspace.regionsLoading && !regions.length)}
          error={workspace.nodeError}
          hasRegions={regions.length > 0}
          onOpenRegions={() => setDrawer('left')}
          onRetry={workspace.load}
        />
      )}

      <ToolsPanel open={drawer === 'right'} panel={shownPanel} onSelect={showPanel} onClose={() => setDrawer(null)}>
        {!activeRegion && <div className="empty-panel">打开一个区域后，这里会显示图谱、知识和报告。</div>}
        {shownPanel === 'graph' && activeRegion && (
          <GraphCanvas
            regionId={activeRegion.id}
            nodes={nodes}
            positions={workspace.positions}
            activeNodeId={activeNodeId}
            generating={generating}
            landedId={capsuleFlow.landedId}
            unfolding={workspace.unfoldingId === activeRegion.id}
            drop={drag.held?.phase === 'held' ? { enter: drag.enter, leave: drag.leave, over: drag.held.over?.kind === 'graph' } : null}
            locate={capsuleFlow.locate}
            relations={relations}
            onFindRelations={findRelations}
            onCloseRelations={closeRelations}
            onVisit={visit}
            meet={merging.rules}
            onPartner={() => { if (activeNode) merging.setPartnerFor(activeNode); }}
            onRootAction={setRootAction}
            onReplay={openReplay}
            onSelect={selectPath}
            onMove={workspace.savePosition}
            onTidy={workspace.tidy}
          />
        )}
        {shownPanel === 'knowledge' && capsule && <div className="empty-panel">灵感胶囊还没有知识卡。放进区域后，就能从回答里提取。</div>}
        {shownPanel === 'knowledge' && activeNode && !capsule && (
          <KnowledgeCards
            key={activeNode.id}
            nodeId={activeNode.id}
            nodes={nodes}
            sourceMessageId={knowledgeSource?.nodeId === activeNode.id ? knowledgeSource.id : null}
            onNavigate={openNode}
            onChanged={workspace.refresh}
          />
        )}
        {shownPanel === 'report' && activeRegion && (
          <Report
            region={activeRegion}
            rounds={Object.values(nodes).reduce((sum, node) => sum + (node.virtual ? 0 : node.rounds), 0)}
            nodeCount={Object.values(nodes).filter((node) => !node.virtual).length}
            state={reports[activeRegion.id]}
            onLoad={loadReport}
            onGenerate={generateReport}
            onCancel={cancelReport}
            onNavigate={visit}
            onAsk={ask}
            onDraft={addToDraft}
            onClose={closeReport}
          />
        )}
      </ToolsPanel>

      {relations.search && !drawer && <button className="button primary back-to-relations" onClick={() => showPanel('graph')}>回到比较</button>}
      <Linger>{drawer && <Scrim onClose={() => setDrawer(null)} />}</Linger>
      <Linger>{notice && <Notice text={notice} onClose={() => setNotice('')} />}</Linger>
      <Linger>
        {settingsOpen && (
          <SettingsDialog settings={settings} onSaved={setSettings} onClose={() => setSettingsOpen(false)}>
            <VersionNote update={update} />
          </SettingsDialog>
        )}
      </Linger>
      <Linger>
        {rootAction && activeRegion && (
          <RootDialog
            key={activeRegion.id}
            action={rootAction}
            region={activeRegion}
            nodes={nodes}
            offline={settings?.provider === 'fake'}
            onAdd={workspace.addRoot}
            onAdopt={workspace.adopt}
            onClose={() => setRootAction(null)}
          />
        )}
      </Linger>
      <MergeDialogs merging={merging} offline={settings?.provider === 'fake'} onExtend={workspace.extend} onExtended={startAt} />
      <Linger duration={320}>
        {replaying && activeRegion && (
          <Replay
            key={activeRegion.id}
            regionId={activeRegion.id}
            regionName={activeRegion.name}
            present={nodes}
            onOpen={openNode}
            onClose={() => setReplaying(false)}
          />
        )}
      </Linger>
      <Linger>
        {deletion && (
          <DeletionDialog target={deletion} onConfirm={() => void removal.confirm(deletion)} onClose={() => setDeletion(null)} />
        )}
      </Linger>
      <CapsuleGhost held={drag.held} ghost={drag.ghost} />
    </div>
  );
}
