import { useEffect, useMemo, useState } from 'react';
import { useReports } from '../features/analysis/useReports';
import { useMessageStream } from '../features/conversation/useMessageStream';
import type { RootAction } from '../features/region/RootActions';
import { useRelations } from '../features/relations/useRelations';
import { useModelSettings } from '../features/settings/useModelSettings';
import { useUpdate } from '../features/update/useUpdate';
import { errorText, exportRegion } from '../shared/api';
import { tellShell, useWindowDrag } from '../shared/shell';
import { rememberedNode, useAppStore } from '../shared/store';
import type { Message, PanelSelection } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { useAsk } from './useAsk';
import { useBackAndMenu } from './useBackAndMenu';
import { useBranch } from './useBranch';
import { useCapsuleFlow } from './useCapsuleFlow';
import { useCapsules } from './useCapsules';
import { useComposer } from './useComposer';
import { useDeletion } from './useDeletion';
import { useMerge } from './useMerge';
import { useNavigation } from './useNavigation';
import { useWorkspace } from './useWorkspace';

/** 把各个 use… 接到一起：谁变了要通知谁。画面在 LeftSide、Talk、RightSide、Dialogs 里，这里没有一行样子。 */
export function useApp() {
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
  const reporting = useReports();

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
      closing(removal.deletion, () => removal.setDeletion(null)),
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

  return {
    // 正开着什么
    activeRegionId, activeRegion, activeNodeId, activeNode, capsule, capsules, regions, nodes, generating, highlight, knowledgeSource,
    offline: settings?.provider === 'fake',
    // 各块数据
    workspace, chat, composer, merging, relations, reporting, removal, drag, capsuleFlow, settings, setSettings, update,
    // 抽屉和窗口。拿起胶囊时右栏先换成图谱，才有地方放
    drawer, setDrawer, panel: drag.held && activeRegion ? 'graph' as const : panel, showPanel,
    rootAction, setRootAction, replaying, setReplaying, settingsOpen, setSettingsOpen, notice, setNotice, createRequest,
    // 能做的事
    openNode, openCapsule, visit, selectPath, startAt, branch, branchText, ask, addToDraft, quoteText, sendDraft, reloadMessages,
    openKnowledge, closeReport, findRelations, closeRelations, exportFile,
  };
}

export type AppModel = ReturnType<typeof useApp>;
