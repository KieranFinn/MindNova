import { LiveComposer } from '../features/companion/signals';
import { onPhone } from '../shared/shell';
import { useStore } from 'zustand';
import { useEvent } from '../shared/useEvent';
import { inertRef } from '../shared/Linger';
import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { ReturnCapsule } from '../features/capsule/CapsuleActions';
import { ConversationPanel } from '../features/conversation/ConversationPanel';
import { ModelPending } from '../features/settings/ModelPending';
import { localAddress } from '../shared/profileTemplate';
import type { Message } from '../shared/types';
import type { AppModel } from './useApp';
import { ChatControls } from './ChatControls';
import { Welcome } from './Welcome';
import { useNodeDrift } from '../features/intent/useNodeDrift';

const NO_MESSAGES: Message[] = [];

type Kept = { view: ReactElement; slot: number; id: string };

/**
 * 保留正在固定的原对话。两个槽位的物理顺序始终不变，WebKit 不会因为节点排序重载网页。
 * 隐藏时暂停，切回原节点时重新接收当前数据。切换区域、删除来源或替换固定项即释放。
 */
export function Talk({ app }: { app: AppModel }) {
  const drift = useNodeDrift(app);
  const activeSlot = useRef(0);
  const kept = useRef<Kept>();
  const { saved, item } = app.dock;
  const exists = saved && (app.nodes[saved.nodeId] || app.capsules.some(c => c.id === saved.nodeId));
  const retained = exists && kept.current?.id === saved.id ? kept.current : undefined;
  const slot = retained ? (item ? retained.slot : 1 - retained.slot) : activeSlot.current;
  const view = <ActiveTalk app={app} drift={drift} />;
  useLayoutEffect(() => {
    activeSlot.current = slot;
    if (item && app.activeNode?.id === item.nodeId) kept.current = { view: <ActiveTalk app={app} parked />, slot, id: item.id };
    else if (!retained) kept.current = undefined;
  });
  // 窄屏右栏上的网页仍在对话里，切换时不能把正在操作的那一页一并禁用。
  const covered = !!app.drawer && !(app.drawer === 'right' && app.dock.visible);
  return <>{[0, 1].map(index => (
    <div className="conversation-seat" key={index} hidden={slot !== index} ref={inertRef(covered)}>
      <LiveComposer.Provider value={index === slot}>
        {index === slot ? view : index === retained?.slot ? retained.view : null}
      </LiveComposer.Provider>
    </div>
  ))}</>;
}

/** 中间：正在看的这段对话。一个区域都没有时是欢迎页。 */
function ActiveTalk({ app, parked = false, drift }: { app: AppModel; parked?: boolean; drift?:ReturnType<typeof useNodeDrift> }) {
  const { activeNode: node, activeRegion, capsule, chat, composer, workspace } = app;
  const summary = app.settings?.taskModels?.summary;
  const summaryNote = summary?.provider === 'openai'
    ? `长对话可能把早期内容发送给摘要模板「${summary.profileName ?? summary.model}」${localAddress(summary.baseUrl) ? '。' : '，可能收费。'}`
    : undefined;
  const draft = useStore(composer.drafts, texts => node ? texts[node.id] ?? '' : '');
  const panes = { ...app.sides, docked:!!app.dock.item, search:app.openSearch };
  const retry = useEvent((nodeId: string, requestId?: string) => {
    if (!node || nodeId !== node.id || parked) return;
    const original = chat.prepareRetry(nodeId, requestId, node);
    if (!original) return;
    if (!original.restricted) return original.onConfirm();
    app.setNotice('这次提问引用过旧资料，请核对内容后另发一问。');
  });
  if (!node) {
    return (
      <Welcome
        loading={workspace.nodesLoading || (workspace.regionsLoading && !app.regions.length)}
        error={workspace.nodeError || workspace.regionError}
        app={app} panes={panes}
        onRetry={workspace.load}
      />
    );
  }
  const page = chat.pages[node.id];
  return (
    <>
    <ConversationPanel
      drift={drift}
      node={node}
      parked={parked}
      quickSettings={!parked && <ChatControls app={app} />}
      quickSaving={app.quickSaving}
      phoneDraft={onPhone && !parked && !app.drawer && !app.settingsOpen && !app.graphFull && !app.dock.selected
        ? node.id : undefined}
      nodes={app.nodes}
      messages={page?.messages ?? NO_MESSAGES}
      stream={chat.streams[node.id]}
      loading={page?.loading ?? true}
      loadError={page?.error}
      draft={draft}
      intentEngine={parked ? undefined : app.intentEngine}
      inspiration={parked ? undefined : app.inspiration.preview}
      highlight={app.highlight}
      reading={app.reading}
      backLink={!parked && app.backLink && <div className="reading-return">
        <button className="text-button" type="button" onClick={app.backLink.resume}>
          ← {app.backLink.replay ? '返回回放' : '返回刚才的位置'}
        </button>
        <span>{app.backLink.title}</span>
        <button className="icon-button" type="button" onClick={app.backLink.dismiss} aria-label="关闭返回提示">×</button>
      </div>}
      offline={app.offline}
      modelWait={app.starting === node.id ? <span role="status">正在创建研究区域…</span>
        : !app.settings ? <ModelPending retry={app.retrySettings} />
        : app.needsModel && <button type="button" className="text-button connect-chat" onClick={() => app.setSettingsOpen('model')}>
          连接模型后继续提问
        </button>}
      summaryNote={summaryNote}
      focusRequest={composer.focusRequest}
      panes={panes}
      onOpenSettings={page => app.setSettingsOpen(page ?? 'model')}
      modelVersion={app.settings?.version}
      onRepair={app.setSettingsOpen}
      onNavigate={capsule ? app.openCapsule : app.openNode}
      onConfirmVirtual={workspace.confirmVirtual}
      onDraft={(value) => composer.setDraft(node.id, value)}
      onSend={() => { app.sendDraft(); return true; }}
      onCancel={() => chat.cancel(node.id)}
      onRetryLoad={app.reloadMessages}
      onQuote={app.quoteText}
      onAsk={app.ask}
      onRetry={retry}
      merge={app.merging.side}
      returnAction={node.adoptionVersion && !node.parentId && !node.lockedBy && (
        <ReturnCapsule key={node.id} node={node} count={app.capsules.length} generating={app.generating.has(node.id)}
          hasChildren={app.actions.spaces.parents.has(node.id)}
          onPark={node.placement === 'main' ? () => app.actions.move(node.id, 'independent') : undefined}
          onReturn={app.capsuleFlow.withdraw} />
      )}
      capsule={capsule && {
        regionName: activeRegion?.name, onAdopt: () => app.capsuleFlow.adopt(capsule, activeRegion!.id).land(),
      }}
    />
    </>
  );
}
