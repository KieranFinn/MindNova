import { useEffect, useMemo, useState } from 'react';
import { useIntentEngine } from '../features/intent/useIntentEngine';
import { useInteractionDock } from '../features/interactive/Dock';
import { useReports } from '../features/analysis/useReports';
import { reviewBudget } from '../features/intent/preferences';
import { completedRounds, useMessageStream } from '../features/conversation/useMessageStream';
import type { RootAction } from '../features/region/RootActions';
import { useModelSettings } from '../features/settings/useModelSettings';
import { useUpdate } from '../features/update/useUpdate';
import { errorText, exportRegion } from '../shared/api';
import type { SearchTarget } from '../features/conversation/searchTarget';
import { RECENT_COUNT } from '../shared/capsule';
import { onPhone, realModelOnly, tellShell, useWindowDrag } from '../shared/shell';
import { rememberedNode, useAppStore } from '../shared/store';
import type { ConversationNode, Message, PanelSelection } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { questionTitle } from '../shared/words';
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
  const [drawer, setDrawer, shell, sides] = useDrawer();
  const [rootAction, setRootAction] = useState<RootAction | null>(null);
  const [graphFull, setGraphFull] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean | 'secret' | 'model' | 'intent' | 'storage'>(false);
  const [notice, setNotice] = useState('');
  const [createRequest, setCreateRequest] = useState(0);
  const [search, setSearch] = useState<{ all:boolean }>();
  const composer = useComposer();
  const { settings, setSettings, retrySettings, needsModel } = useModelSettings();
  const [quickSaving, setQuickSaving] = useState(false);
  const update = useUpdate();
  const reporting = useReports();

  const loadConversation = useEvent((nodeId: string, regionId?: string, messages?: Message[]) => {
    void chat.loadMessages(nodeId, undefined, regionId, messages);
  });
  // 自动恢复不应收起用户在启动期间刚打开的侧栏。
  const restoreNode = useEvent((nodeId: string, regionId: string) => {
    selectNode(nodeId);
    loadConversation(nodeId, regionId);
  });
  const { highlight, reading, openNode, openCapsule, locate, visit, setOut, comeBack, origin, returnTo, stay,
    replay, openReplay, closeReplay, fromReplay } = useNavigation({
    shell, drawer, setDrawer, graphFull, setGraphFull,
    arrived(nodeId, regionId, messages) {
      setDrawer(null);
      loadConversation(nodeId,regionId,messages);
    },
  });
  const { capsules, ...capsuleBox } = useCapsules(setNotice);
  const workspace = useWorkspace(openNode, restoreNode, setNotice, useEvent((id: string) => {
    if (!capsules.some(item => item.id === id)) return false;
    openCapsule(id);
    return true;
  }));
  const { regions } = workspace;
  const recent = useMemo(() => new Set(capsules.slice(0, RECENT_COUNT).map(c => c.id)), [capsules]);
  const chat = useMessageStream({
    review: useEvent((version:number, nodeId:string) => reviewBudget(settings, version, workspace.nodes[nodeId])),
    owner:useEvent((id:string):string|undefined=>workspace.nodes[id]?.regionId ?? capsules.find(c=>c.id===id)?.regionId),
    retain: useEvent((id: string): boolean => id === activeNodeId || id === dock.saved?.nodeId || recent.has(id)),
    onRounds: workspace.noteRounds,
    onSettled: useEvent(() => {
      void workspace.refresh();
      void capsuleBox.refresh();
    }),
    onRejected: useEvent((nodeId: string, content: string, requestId: string) => {
      if (!composer.canPrefill(nodeId)) {
        composer.keepUnsent(nodeId + ':' + requestId, content);
        return false;
      }
      composer.giveBack(nodeId, content);
      return true;
    }),
    forAnswer: useEvent((id: string, version: number): ((message: Message) => void) | undefined =>
      intentEngine.forAnswer(id, version)),
  });
  const talking = useMemo(() => new Set(Object.values(chat.streams)
    .filter(stream => stream.status === 'generating').map(stream => stream.nodeId)), [chat.streams]);
  const merging = useMerge({
    workspace, activeNodeId, generating: talking, openNode, visit, putDraft: composer.setDraft, onError: setNotice,
  });
  const { nodes, writingId } = merging;
  const generating = useMemo(() => (writingId ? new Set([...talking, writingId]) : talking), [talking, writingId]);
  // 侧栏首问和从回答展开的追问沿用配图偏好，不带主对话中暂选的图。
  const sendFirst = useEvent((nodeId: string, text: string, requestId?: string) =>
    chat.send(nodeId, text, requestId));
  const [starting, setStarting] = useState<string>();
  const startStudy = useEvent((text: string) => {
    if (!settings || needsModel || starting || quickSaving || !text.trim() || useAppStore.getState().activeNodeId) return;
    const { rootNodeId, ready } = workspace.addRegion(questionTitle(text));
    setStarting(rootNodeId);
    if (!onPhone) composer.focus();
    void ready.then(saved => {
      setStarting(undefined);
      if (!saved) return;
      if (useAppStore.getState().activeNodeId !== rootNodeId) {
        if (composer.canPrefill(rootNodeId)) composer.giveBack(rootNodeId, text);
        else composer.keepUnsent(rootNodeId + ':first', text);
      } else void sendFirst(rootNodeId, text);
    });
    return ready;
  });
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
  const previous = origin && (nodes[origin.nodeId] ?? capsules.find(item => item.id === origin.nodeId));
  const backLink = previous && origin && {
    title: previous.title, replay: !!origin.replay, dismiss: stay,
    resume: () => returnTo(nodes[previous.id] ? 'dialogue' : 'capsule'),
  };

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
    // 拿起时只冻结列表的位置。松手、飞到时仍用最新的胶囊和已读到的完整回答。
    latestCapsule: useEvent((held: ConversationNode) => {
      const current = capsules.find(item => item.id === held.id) ?? held;
      const rounds = completedRounds(chat.pages[held.id]?.messages ?? []);
      return rounds > current.rounds ? { ...current, rounds } : current;
    }),
    usedReferences: id => !!chat.pages[id]?.messages?.some(item => item.context?.referenceIds?.length),
  });

  const actions = useSpaceActions({
    meet: merging.rules,
    workspace, nodes, region: activeRegion, capsules, flow: capsuleFlow, log: moveLog, onError: setNotice,
  });
  const moving = !!activeRegion && (!!drag.held || !!actions.drag.held);

  const { startAt, fromPreview } = useBranch({
    addChild: workspace.addChild, composer, openNode, send:sendFirst,
  });
  const draftTargets = [origin?.panel === 'report' && previous?.id !== activeNodeId ? previous : undefined, activeNode]
    .filter((node): node is ConversationNode => !!node && !!nodes[node.id] && !node.lockedBy && node.id !== writingId);
  const addToDraft = useEvent((text: string, target: string) => {
    if (!draftTargets.some(node => node.id === target) || useAppStore.getState().activeRegionId !== activeRegionId) {
      setNotice('这段对话暂时无法写入草稿，请重新选择。');
      return;
    }
    // 查来源只是临时跳转。明确选择草稿去向后，关闭报告也留在接收草稿的节点。
    if (target !== activeNodeId) returnTo('draft');
    if (useAppStore.getState().activeNodeId !== target) return;
    stay();
    if (intentEngine.pad) intentEngine.close();
    composer.add(text);
    setDrawer(null);
  });
  const quoteText = useEvent((text: string) => {
    if (intentEngine.pad) intentEngine.close();
    composer.addQuote(text);
    setDrawer(null);
  });
  const removal = useDeletion({ workspace, capsuleBox, chat, dropDrafts: composer.dropDrafts, leaveCapsule, onError: setNotice });
  const page = activeNodeId ? chat.pages[activeNodeId] : undefined;
  const messages = page?.messages;
  const last = messages?.[messages.length - 1];
  const intentEngine = useIntentEngine({
    owner:activeNode, nodes, messages, settings, create:fromPreview, region:activeRegion,
    // 分支只选中图谱页签。侧栏开合留给用户，建议到达时由 SideLights 提醒。
    selectGraph: () => { dock.hide(); selectPanel('graph'); },
    evidence: {
    regionId: activeRegion?.id ?? null,
    node: capsule ? undefined : activeNode,
    answer: last?.role === 'assistant' && last.status === 'completed' ? last.id + '/' + (last.revision ?? '') : undefined,
    drafts: composer.drafts,
    paused: !settings || !activeNodeId || !!page?.loading || !!page?.error
      || !!chat.streams[activeNodeId] || talking.size > 0 || !!writingId || moving || workspace.nodesLoading
      || graphFull || !!replay || !!settingsOpen || !!search || !!actions.menu || !!rootAction || !!notice || !!merging.session
      || composer.finding || !!removal.deletion || !!capsuleFlow.transfer || !!actions.blocked,
    setDraft: composer.setDraft, canPrefill: composer.canPrefill,
    focus: () => { setDrawer(null); composer.focus(); },
    },
  });
  const inspiration = intentEngine.inspiration;
  useEffect(() => {
    if (rootAction !== 'peer') return;
    intentEngine.startName();
    return intentEngine.stopName;
  },[rootAction,activeRegion?.id,intentEngine.startName,intentEngine.stopName]);
  const [branchAt, setBranchAt] = useState<string>();
  const branchLatest = useEvent((nodeId: string) => {
    setGraphFull(false);
    setBranchAt(nodeId);
    openNode(nodeId);
  });
  useEffect(() => {
    if (!branchAt) return;
    if (branchAt !== activeNodeId) { setBranchAt(undefined); return; }
    if (!page || page.loading) return;
    setBranchAt(undefined);
    if (page.error || !activeNode || activeNode.lockedBy || activeNode.virtual) return;
    const answer = page.messages.slice().reverse().find(item => item.role === 'assistant' && item.status === 'completed');
    if (!answer) { setNotice('这条思路还没有完整回答。'); return; }
    if (intentEngine.trigger.active !== answer.id) intentEngine.trigger.open({ nodeId:branchAt, messageId:answer.id });
    else composer.focus();
  }, [branchAt, activeNodeId, activeNode, page, intentEngine.trigger, composer.focus]);
  const sendDraft = useEvent(() => {
    const content = activeNodeId ? composer.getDraft(activeNodeId) : '';
    if (quickSaving || !activeNodeId || starting === activeNodeId || !content?.trim() || generating.has(activeNodeId)) return;
    // 流已启动、界面还没来得及重画时也不能清空下一条草稿。
    if (useAppStore.getState().activeNodeId !== activeNodeId || chat.busy(activeNodeId)) return;
    const token = inspiration.take(activeNodeId, content);
    const source = token && activeNode && !capsule ? {
      token, regionId: activeNode.regionId, adoptionVersion: activeNode.adoptionVersion ?? null,
    } : undefined;
    composer.setDraft(activeNodeId, '', content);
    void chat.send(activeNodeId, content, undefined, source);
  });
  const reloadMessages = useEvent(() => { if (activeNodeId) void chat.loadMessages(activeNodeId); });

  const dock = useInteractionDock(activeNodeId, activeRegionId, drawer, setDrawer, moving, id => {
    if (nodes[id]) openNode(id);
    else if (capsules.some(capsule => capsule.id === id)) openCapsule(id);
  }, sides.folded.right, () => sides.fold('right',false));
  const showPanel = useEvent((next: PanelSelection) => {
    if (next === 'report' && (panel !== 'report' || dock.selected)) setOut();
    dock.hide();
    selectPanel(next);
    setDrawer('right');
  });
  const closeReport = useEvent(() => {
    selectPanel('graph');
    setDrawer(null);
    comeBack((nodeId) => nodeId in nodes);
  });
  const exportFile = useEvent(async (regionId: string) => {
    try {
      await exportRegion(regionId);
    } catch (error) {
      setNotice(errorText(error, '导出失败'));
    }
  });

  const openSearch = useEvent((all:boolean) => {
    if (!search && shell.current?.querySelector('dialog:modal')) return;
    actions.close();
    setSearch({ all: all || !activeNodeId });
  });
  const jumpToHit = useEvent((hit:SearchTarget) => {
    setSearch(undefined);
    setGraphFull(false);
    workspace.showResult(hit);
    capsuleBox.matchOwner(hit.node);
    locate(hit);
  });

  /** 收得掉就收掉。 */
  const closing = (open: unknown, close: () => void) => () => {
    if (open) close();
    return Boolean(open);
  };
  useBackAndMenu({
    search:openSearch,
    focusComposer:() => {
      if (!search && shell.current?.querySelector('dialog:modal')) return;
      setSearch(undefined);
      actions.close();
      setGraphFull(false);
      setDrawer(null);
      requestAnimationFrame(() => shell.current?.querySelector<HTMLTextAreaElement>(
        '.conversation-seat:not([hidden]) .composer textarea, #first-question')?.focus());
    },
    openSettings: section => setSettingsOpen(section ?? true),
    checkUpdate: () => void update.check(),
    newRegion: () => {
      setDrawer('left');
      setCreateRequest((count) => count + 1);
    },
    exportRegion: () => { if (activeRegionId) void exportFile(activeRegionId); },
    showPanel,
    back: [
      () => cancelModal(shell.current),
      // 先退到快捷设置首页，再关菜单，避免一键退出当前分支或侧栏。
      () => {
        const back = shell.current?.querySelector<HTMLButtonElement>('[data-model-back]');
        back?.click();
        return !!back;
      },
      closing(actions.menu, actions.close),
      closing(capsuleFlow.transfer, capsuleFlow.cancelTransfer),
      closing(removal.deletion, () => removal.setDeletion(null)),
      closing(rootAction, () => setRootAction(null)),
      closing(merging.partnerFor, () => merging.setPartnerFor(null)),
      closing(merging.session, merging.closeSession),
      closing(merging.extending, () => merging.setExtending(null)),
      closing(replay, closeReplay),
      closing(settingsOpen, () => setSettingsOpen(false)),
      closing(graphFull, () => setGraphFull(false)),
      closing(drawer, () => setDrawer(null)),
      closing(intentEngine.pad, intentEngine.close),
      closing(inspiration.preview, inspiration.close),
      closing(backLink, () => backLink?.resume()),
      closing(activeNode?.parentId, () => openNode(activeNode!.parentId!)),
      closing(capsule && homeNode(), () => openNode(homeNode()!)),
    ],
  });
  useWindowDrag();
  const title = activeRegion?.name ?? '';
  useEffect(() => tellShell({ kind: 'title', text: title }), [title]);

  return {
    // 正开着什么
    activeRegionId, activeRegion, activeNodeId, activeNode, capsule, capsules, regions, nodes, generating, highlight, reading, backLink,
    firstUse: realModelOnly && (!onPhone || !settings || needsModel) && !regions.length && !capsules.length && !activeNodeId && !createRequest && !drawer,
    offline: settings?.provider === 'fake', needsModel, starting, quickSaving, setQuickSaving,
    // 各块数据
    workspace, chat, composer, inspiration, intentEngine, merging, actions, reporting, removal, drag, capsuleFlow, settings, setSettings, retrySettings, update,
    // 抽屉和窗口。拿起胶囊时右栏先换成图谱，才有地方放
    shell, drawer, setDrawer, sides, dock, panel: moving ? 'graph' as const : panel, showPanel,
    rootAction, setRootAction, replay, openReplay, closeReplay, fromReplay, graphFull, setGraphFull, settingsOpen, setSettingsOpen, notice, setNotice, createRequest,
    // 能做的事
    openNode, openCapsule, visit, selectPath, startStudy, startAt, branchLatest, ask, draftTargets, addToDraft, quoteText, sendDraft, reloadMessages,
    closeReport, exportFile, search, openSearch, setSearch, jumpToHit,
  };
}

export type AppModel = ReturnType<typeof useApp>;
