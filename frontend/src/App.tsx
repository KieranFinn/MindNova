import { useEffect, useMemo, useRef, useState } from 'react';
import { Sidebar } from './app/Sidebar';
import { ToolsPanel } from './app/ToolsPanel';
import { useAsk } from './app/useAsk';
import { useDrafts } from './app/useDrafts';
import { useWorkspace, type Anchor } from './app/useWorkspace';
import { Welcome } from './app/Welcome';
import { KnowledgeCards } from './features/analysis/KnowledgeCards';
import { Report } from './features/analysis/Report';
import { useReports } from './features/analysis/useReports';
import { ConversationPanel } from './features/conversation/ConversationPanel';
import type { Highlight } from './features/conversation/MessageList';
import { useMessageStream } from './features/conversation/useMessageStream';
import { GraphCanvas } from './features/graph/GraphCanvas';
import { subtreeIds } from './features/graph/layout';
import { DeleteDialog } from './features/region/DeleteDialog';
import { NodeTree } from './features/region/NodeTree';
import { RegionList } from './features/region/RegionList';
import { RootDialog, type RootAction } from './features/region/RootActions';
import { Replay } from './features/replay/Replay';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useModelSettings } from './features/settings/useModelSettings';
import { UpdateNotice, VersionNote } from './features/update/UpdateNotice';
import { useUpdate } from './features/update/useUpdate';
import { errorText, exportRegion } from './shared/api';
import { tellShell, useShellCommands, useWindowDrag, type ShellCommand } from './shared/shell';
import { useAppStore } from './shared/store';
import { quote, shortTitle } from './shared/text';
import type { ConversationNode, Message, PanelSelection, Region } from './shared/types';
import { useEvent } from './shared/useEvent';

type Deletion =
  | { type: 'region'; region: Region }
  | { type: 'node'; node: ConversationNode; subtree: Set<string> };

const NO_MESSAGES: Message[] = [];

/** 只负责把各块拼起来：数据在各个 use… 里，画面在 features 里。 */
export default function App() {
  const { activeRegionId, activeNodeId, panel, selectNode, selectPanel } = useAppStore();
  const [drawer, setDrawer] = useState<'left' | 'right' | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [knowledgeSource, setKnowledgeSource] = useState<Message | null>(null);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [rootAction, setRootAction] = useState<RootAction | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const [createRequest, setCreateRequest] = useState(0);
  // 打开报告之前所在的节点：顺着引用逛了一圈之后，关掉报告能回到原处
  const beforeReport = useRef<string | null>(null);
  const { drafts, setDraft, dropDrafts } = useDrafts();
  const { settings, setSettings } = useModelSettings();
  const update = useUpdate();
  const { reports, loadReport, generateReport, cancelReport } = useReports();

  const openNode = useEvent((nodeId: string, messageId?: string) => {
    selectNode(nodeId);
    setHighlight(messageId ? { messageId, at: Date.now() } : null);
    setDrawer(null);
    beforeReport.current = null;
    void chat.loadMessages(nodeId);
  });
  const workspace = useWorkspace(openNode);
  const { regions, nodes } = workspace;
  const chat = useMessageStream({
    onSettled: useEvent(() => void workspace.refresh()),
    onRejected: useEvent((nodeId: string, content: string) => {
      setDraft(nodeId, drafts[nodeId] ? `${content}\n\n${drafts[nodeId]}` : content);
    }),
  });
  const ask = useAsk({ nodes, addChild: workspace.addChild, openNode, send: chat.send });

  const activeRegion = regions.find((region) => region.id === activeRegionId);
  const activeNode = activeNodeId ? nodes[activeNodeId] : undefined;
  const generatingKey = Object.values(chat.streams)
    .filter((stream) => stream.status === 'generating').map((stream) => stream.nodeId).sort().join(',');
  const generating = useMemo(() => new Set(generatingKey.split(',')), [generatingKey]);

  const focusComposer = () => setFocusRequest((count) => count + 1);
  const selectPath = useEvent((nodeId: string) => {
    openNode(nodeId);
    if (nodes[nodeId]?.virtual) focusComposer();
  });

  const branch = useEvent(async (anchor: Anchor, title: string, draft?: string) => {
    const child = await workspace.addChild(anchor, title);
    if (draft) setDraft(child.id, draft);
    if (useAppStore.getState().activeRegionId !== child.regionId) return;
    openNode(child.id);
    focusComposer();
  });
  const branchText = useEvent(async (anchor: Anchor, text: string) => {
    try {
      await branch(anchor, shortTitle(text), quote(text));
    } catch (error) {
      setNotice(errorText(error, '分支创建失败'));
    }
  });
  const addToDraft = useEvent((text: string) => {
    if (!activeNodeId) return;
    const draft = drafts[activeNodeId]?.trimEnd();
    setDraft(activeNodeId, draft ? `${draft}\n\n${text}` : text);
    setDrawer(null);
    focusComposer();
  });
  const sendDraft = useEvent(() => {
    const content = activeNodeId ? drafts[activeNodeId] : '';
    if (!activeNodeId || !content?.trim() || generating.has(activeNodeId)) return;
    setDraft(activeNodeId, '');
    void chat.send(activeNodeId, content);
  });

  const quoteText = useEvent((text: string) => addToDraft(quote(text)));
  const reloadMessages = useEvent(() => { if (activeNodeId) void chat.loadMessages(activeNodeId); });

  const showPanel = useEvent((next: PanelSelection) => {
    if (next === 'report' && panel !== 'report') beforeReport.current = activeNodeId;
    selectPanel(next);
    setDrawer('right');
  });
  const openKnowledge = useEvent((message: Message) => {
    setKnowledgeSource(message);
    showPanel('knowledge');
  });
  const openFromReport = useEvent((nodeId: string, messageId?: string) => {
    const back = beforeReport.current;
    openNode(nodeId, messageId);
    beforeReport.current = back;
  });
  const closeReport = useEvent(() => {
    const back = beforeReport.current;
    selectPanel('graph');
    setDrawer(null);
    if (back && back !== activeNodeId && nodes[back]) openNode(back);
  });

  const exportFile = useEvent(async (regionId: string) => {
    try {
      await exportRegion(regionId);
    } catch (error) {
      setNotice(errorText(error, '导出失败'));
    }
  });
  /** 安卓的返回键：先收起盖在上面的东西，再回到父节点，都没有了才离开应用。 */
  const goBack = () => {
    if (deletion) setDeletion(null);
    else if (rootAction) setRootAction(null);
    else if (replaying) setReplaying(false);
    else if (settingsOpen) setSettingsOpen(false);
    else if (drawer) setDrawer(null);
    else if (activeNode?.parentId) openNode(activeNode.parentId);
    else tellShell({ kind: 'leave' });
  };
  useShellCommands(useEvent((command: ShellCommand) => {
    if (command === 'settings') setSettingsOpen(true);
    else if (command === 'check-update') {
      setSettingsOpen(true);
      void update.check();
    } else if (command === 'new-region') {
      setDrawer('left');
      setCreateRequest((count) => count + 1);
    } else if (command === 'export') {
      if (activeRegionId) void exportFile(activeRegionId);
    } else if (command === 'back') {
      goBack();
    } else showPanel(command === 'panel-graph' ? 'graph' : command === 'panel-knowledge' ? 'knowledge' : 'report');
  }));
  useWindowDrag();
  const title = activeRegion?.name ?? '';
  useEffect(() => tellShell({ kind: 'title', text: title }), [title]);

  const openReplay = useEvent(() => setReplaying(true));
  const askDeleteNode = useEvent((node: ConversationNode) => {
    setDeletion({ type: 'node', node, subtree: subtreeIds(nodes, node.id) });
  });
  async function confirmDeletion(target: Deletion) {
    if (target.type === 'region') {
      const own = target.region.id === activeRegionId ? Object.keys(nodes) : [];
      chat.forget(own);
      await workspace.removeRegion(target.region);
      dropDrafts(own); // 删成功了才丢草稿
      return;
    }
    chat.forget(target.subtree);
    await workspace.removeNodes(target.node, target.subtree);
    dropDrafts(target.subtree);
  }

  return (
    <div className="app-shell">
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
          reporting={Boolean(activeRegionId && reports[activeRegionId]?.generating)}
          onRetry={workspace.load}
          onSelect={workspace.openRegion}
          onCreate={async (name) => {
            await workspace.addRegion(name);
            focusComposer();
          }}
          onRename={workspace.renameRegion}
          onDelete={(region) => setDeletion({ type: 'region', region })}
          onExport={(region) => void exportFile(region.id)}
          onReport={() => showPanel('report')}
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
            onDelete={askDeleteNode}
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
          draft={drafts[activeNode.id] ?? ''}
          highlight={highlight}
          offline={settings?.provider === 'fake'}
          focusRequest={focusRequest}
          onOpenRegions={() => setDrawer('left')}
          onOpenTools={() => setDrawer('right')}
          onOpenSettings={() => setSettingsOpen(true)}
          onNavigate={openNode}
          onConfirmVirtual={workspace.confirmVirtual}
          onDraft={(value) => setDraft(activeNode.id, value)}
          onSend={sendDraft}
          onCancel={() => chat.cancel(activeNode.id)}
          onRetryLast={() => chat.retry(activeNode.id)}
          onRetryLoad={reloadMessages}
          onQuote={quoteText}
          onBranchText={branchText}
          onBranch={branch}
          onAsk={ask}
          onRetry={chat.retry}
          onKnowledge={openKnowledge}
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

      <ToolsPanel open={drawer === 'right'} panel={panel} onSelect={showPanel} onClose={() => setDrawer(null)}>
        {!activeRegion && <div className="empty-panel">打开一个区域后，这里会显示图谱、知识和报告。</div>}
        {panel === 'graph' && activeRegion && (
          <GraphCanvas
            regionId={activeRegion.id}
            nodes={nodes}
            positions={workspace.positions}
            activeNodeId={activeNodeId}
            generating={generating}
            onRootAction={setRootAction}
            onReplay={openReplay}
            onSelect={selectPath}
            onMove={workspace.savePosition}
            onTidy={workspace.tidy}
          />
        )}
        {panel === 'knowledge' && activeNode && (
          <KnowledgeCards
            key={activeNode.id}
            nodeId={activeNode.id}
            nodes={nodes}
            sourceMessageId={knowledgeSource?.nodeId === activeNode.id ? knowledgeSource.id : null}
            onNavigate={openNode}
            onChanged={workspace.refresh}
          />
        )}
        {panel === 'report' && activeRegion && (
          <Report
            region={activeRegion}
            rounds={Object.values(nodes).reduce((sum, node) => sum + (node.virtual ? 0 : node.rounds), 0)}
            nodeCount={Object.values(nodes).filter((node) => !node.virtual).length}
            state={reports[activeRegion.id]}
            onLoad={loadReport}
            onGenerate={generateReport}
            onCancel={cancelReport}
            onNavigate={openFromReport}
            onAsk={ask}
            onDraft={addToDraft}
            onClose={closeReport}
          />
        )}
      </ToolsPanel>

      {drawer && <button className="drawer-scrim" aria-label="关闭抽屉" onClick={() => setDrawer(null)} />}
      {notice && (
        <div className="global-error" role="alert">{notice}<button onClick={() => setNotice('')} aria-label="关闭提示">×</button></div>
      )}
      {settingsOpen && (
        <SettingsDialog settings={settings} onSaved={setSettings} onClose={() => setSettingsOpen(false)}>
          <VersionNote update={update} />
        </SettingsDialog>
      )}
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
      {deletion && (
        <DeleteDialog
          title={deletion.type === 'region' ? '删除研究区域' : '删除节点和它的分支'}
          name={deletion.type === 'region' ? deletion.region.name : deletion.node.title}
          impact={deletion.type === 'region'
            ? '区域里的全部节点、对话、知识卡和报告都会删除。想留底的话，可以先导出。'
            : `将删除它和所有后代，共 ${deletion.subtree.size} 个节点，连同里面的对话和知识卡。演化回放里只留下标题。别的分支不受影响。`}
          onConfirm={() => confirmDeletion(deletion)}
          onClose={() => setDeletion(null)}
        />
      )}
    </div>
  );
}
