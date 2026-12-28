import { useEffect, useMemo, useState } from 'react';
import { useInspiration } from '../features/inspiration/useInspiration';
import { useInteractionDock } from '../features/interactive/Dock';
import { useReports } from '../features/analysis/useReports';
import { completedRounds, useMessageStream } from '../features/conversation/useMessageStream';
import type { RootAction } from '../features/region/RootActions';
import { useRelations } from '../features/relations/useRelations';
import { useModelSettings } from '../features/settings/useModelSettings';
import { useUpdate } from '../features/update/useUpdate';
import { errorText, exportRegion } from '../shared/api';
import { tellShell, useWindowDrag } from '../shared/shell';
import { rememberedNode, useAppStore } from '../shared/store';
import type { ConversationNode, FigureIntent, Message, PanelSelection, SearchOrder, SelectedReferences } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { useDrawer } from './useDrawer';
import { useAsk } from './useAsk';
import { cancelModal, useBackAndMenu } from './useBackAndMenu';
import { useBranch } from './useBranch';
import { useCapsuleFlow } from './useCapsuleFlow';
import { useCapsules } from './useCapsules';
import { useComposer } from './useComposer';
import { useDeletion } from './useDeletion';
import { useMerge } from './useMerge';
import { useNavigation } from './useNavigation';
import { useMoveLog } from './useMoveLog';
import { useSpaceActions } from './useSpaceActions';
import { useWorkspace } from './useWorkspace';

/** 把各个 use… 接到一起：谁变了要通知谁。画面在 LeftSide、Talk、RightSide、Dialogs 里，这里没有一行样子。 */
export function useApp() {
  const { activeRegionId, activeNodeId, panel, selectNode, selectPanel } = useAppStore();
  const [drawer, setDrawer, shell] = useDrawer();
  const [knowledgeSource, setKnowledgeSource] = useState<Message | null>(null);
  const [rootAction, setRootAction] = useState<RootAction | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [graphFull, setGraphFull] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [createRequest, setCreateRequest] = useState(0);
  const composer = useComposer();
  const { settings, setSettings, retrySettings } = useModelSettings();
  const update = useUpdate();
  const reporting = useReports();

  const { highlight, openNode, openCapsule, visit, setOut, comeBack } = useNavigation((nodeId) => {
    setDrawer(null);
    void chat.loadMessages(nodeId);
  });
  const { capsules, ...capsuleBox } = useCapsules(setNotice);
  const workspace = useWorkspace(openNode, setNotice, useEvent((id: string) => {
    if (!capsules.some(item => item.id === id)) return false;
    openCapsule(id);
    return true;
  }));
  const { regions } = workspace;
  const chat = useMessageStream({
    retain: useEvent((id: string): boolean => id === activeNodeId || id === dock.saved?.nodeId || capsules.some(c => c.id === id)),
    onRounds: workspace.noteRounds,
    onSettled: useEvent(() => {
      void workspace.refresh();
      void capsuleBox.refresh();
    }),
    onRejected: composer.giveBack,
  });
  const talking = useMemo(() => new Set(Object.values(chat.streams)
    .filter(stream => stream.status === 'generating').map(stream => stream.nodeId)), [chat.streams]);
  const merging = useMerge({
    workspace, activeNodeId, generating: talking, openNode, visit, putDraft: composer.setDraft, onError: setNotice,
  });
  const { nodes, writingId } = merging;
  const generating = useMemo(() => (writingId ? new Set([...talking, writingId]) : talking), [talking, writingId]);
  const relations = useRelations(activeRegionId, nodes);
  // 侧栏首问和从回答展开的追问沿用配图偏好，不带主对话中暂选的图。
  const sendFirst = useEvent((nodeId: string, text: string, requestId?: string, picked?: SelectedReferences) =>
    chat.send(nodeId, text, requestId, picked, { figures: 'off' as const }));
  const ask = useAsk({
    nodes, addChild: workspace.addChild, openNode, send: sendFirst,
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
  const moveLog = useMoveLog();
  const { drag, ...capsuleFlow } = useCapsuleFlow({
    remember: moveLog.remember,
    box: capsuleBox, workspace, openCapsule, leaveCapsule, send: sendFirst, forget: chat.forget,
    onError: setNotice,
    // 拿起时只冻结列表的位置。松手、飞到时仍用最新的胶囊和已读到的完整回答。
    latestCapsule: useEvent((held: ConversationNode) => {
      const current = capsules.find(item => item.id === held.id) ?? held;
      const rounds = completedRounds(chat.pages[held.id]?.messages ?? []);
      return rounds > current.rounds ? { ...current, rounds } : current;
    }),
    referenceState: (id) => {
      const stream = chat.streams[id];
      if (stream?.status === 'generating' && stream.referenceIds?.length) return 'reading';
      return chat.pages[id]?.messages?.some((item) => item.context?.referenceIds?.length) ? 'used' : undefined;
    },
  });

  const actions = useSpaceActions({
    workspace, nodes, region: activeRegion, capsules, flow: capsuleFlow, log: moveLog, onError: setNotice,
  });
  const moving = !!activeRegion && (!!drag.held || !!actions.drag.held);

  const { startAt, branch, branchText } = useBranch({ addChild: workspace.addChild, composer, openNode });
  const addToDraft = useEvent((text: string) => {
    composer.add(text);
    setDrawer(null);
  });
  const quoteText = useEvent((text: string) => {
    composer.addQuote(text);
    setDrawer(null);
  });
  const removal = useDeletion({ workspace, capsuleBox, chat, dropDrafts: composer.dropDrafts, leaveCapsule, onError: setNotice });
  const page = activeNodeId ? chat.pages[activeNodeId] : undefined;
  const messages = page?.messages;
  const last = messages?.[messages.length - 1];
  const inspiration = useInspiration({
    regionId: activeRegion?.id ?? null,
    node: capsule ? undefined : activeNode,
    answer: last?.role === 'assistant' && last.status === 'completed' ? last.id + '/' + (last.revision ?? '') : undefined,
    drafts: composer.drafts,
    paused: !settings || !activeNodeId || !!page?.loading || !!page?.error
      || !!chat.streams[activeNodeId] || talking.size > 0 || !!writingId || moving || workspace.nodesLoading
      || graphFull || replaying || settingsOpen || !!actions.menu || !!rootAction || !!notice || !!merging.session
      || composer.finding || !!removal.deletion || !!capsuleFlow.transfer || !!actions.blocked,
    setDraft: composer.setDraft, canPrefill: composer.canPrefill,
    focus: () => { setDrawer(null); composer.focus(); },
  });
  const sendDraft = useEvent((picked?: SelectedReferences, intent?: FigureIntent) => {
    const content = activeNodeId ? composer.getDraft(activeNodeId) : '';
    if (!activeNodeId || !content?.trim() || generating.has(activeNodeId)) return;
    if (useAppStore.getState().activeNodeId !== activeNodeId) return;
    const token = inspiration.take(activeNodeId, content);
    const source = token && activeNode && !capsule && !picked && !intent?.figure ? {
      token, regionId: activeNode.regionId, adoptionVersion: activeNode.adoptionVersion ?? null,
    } : undefined;
    composer.setDraft(activeNodeId, '', content);
    void chat.send(activeNodeId, content, undefined, picked, intent, source);
  });
  const reloadMessages = useEvent(() => { if (activeNodeId) void chat.loadMessages(activeNodeId); });

  const dock = useInteractionDock(activeNodeId, activeRegionId, drawer, setDrawer, moving, id => {
    if (nodes[id]) openNode(id);
    else if (capsules.some(capsule => capsule.id === id)) openCapsule(id);
  });
  const showPanel = useEvent((next: PanelSelection) => {
    if (next === 'report' && (panel !== 'report' || dock.selected)) setOut();
    dock.hide();
    selectPanel(next);
    setDrawer(dock.item && !dock.narrow ? null : 'right');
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
  const findRelations = useEvent((focusId: string | null, order?: SearchOrder) => {
    // 清单里点“重新找”“看整个区域”不算重新出发
    if (!relations.search || (focusId && focusId !== relations.search.focusId)) setOut();
    void relations.find(focusId, order);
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
      () => cancelModal(shell.current),
      closing(actions.menu, actions.close),
      closing(capsuleFlow.transfer, capsuleFlow.cancelTransfer),
      closing(removal.deletion, () => removal.setDeletion(null)),
      closing(rootAction, () => setRootAction(null)),
      closing(merging.partnerFor, () => merging.setPartnerFor(null)),
      closing(merging.session, merging.closeSession),
      closing(merging.extending, () => merging.setExtending(null)),
      closing(replaying, () => setReplaying(false)),
      closing(settingsOpen, () => setSettingsOpen(false)),
      closing(graphFull && relations.search, closeRelations),
      closing(graphFull, () => setGraphFull(false)),
      closing(drawer, () => setDrawer(null)),
      closing(relations.search, closeRelations),
      closing(inspiration.preview, inspiration.close),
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
    workspace, chat, composer, inspiration, merging, actions, relations, reporting, removal, drag, capsuleFlow, settings, setSettings, retrySettings, update,
    // 抽屉和窗口。拿起胶囊时右栏先换成图谱，才有地方放
    shell, drawer, setDrawer, dock, panel: moving ? 'graph' as const : panel, showPanel,
    rootAction, setRootAction, replaying, setReplaying, graphFull, setGraphFull, settingsOpen, setSettingsOpen, notice, setNotice, createRequest,
    // 能做的事
    openNode, openCapsule, visit, selectPath, startAt, branch, branchText, ask, addToDraft, quoteText, sendDraft, reloadMessages,
    openKnowledge, closeReport, findRelations, closeRelations, exportFile,
  };
}

export type AppModel = ReturnType<typeof useApp>;
