import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { ReturnCapsule } from '../features/capsule/CapsuleActions';
import { useReferencePicker } from '../features/capsule/ReferencePicker';
import { ConversationPanel } from '../features/conversation/ConversationPanel';
import { ModelPending } from '../features/settings/ModelPending';
import { localAddress } from '../shared/profileTemplate';
import type { Message } from '../shared/types';
import type { AppModel } from './useApp';
import { Welcome } from './Welcome';

const NO_MESSAGES: Message[] = [];

type Kept = { view: ReactElement; slot: number; id: string };

/**
 * 保留正在固定的原对话。两个槽位的物理顺序始终不变，WebKit 不会因为节点排序重载网页。
 * 隐藏时暂停，切回原节点时重新接收当前数据。切换区域、删除来源或替换固定项即释放。
 */
export function Talk({ app }: { app: AppModel }) {
  const activeSlot = useRef(0);
  const kept = useRef<Kept>();
  const { saved, item } = app.dock;
  const exists = saved && (app.nodes[saved.nodeId] || app.capsules.some(c => c.id === saved.nodeId));
  const retained = exists && kept.current?.id === saved.id ? kept.current : undefined;
  const slot = retained ? (item ? retained.slot : 1 - retained.slot) : activeSlot.current;
  const view = <ActiveTalk app={app} />;
  useLayoutEffect(() => {
    activeSlot.current = slot;
    if (item && app.activeNode?.id === item.nodeId) kept.current = { view, slot, id: item.id };
    else if (!retained) kept.current = undefined;
  });
  return <>{[0, 1].map(index => (
    <div className="conversation-seat" key={index} hidden={slot !== index}>
      {index === slot ? view : index === retained?.slot ? retained.view : null}
    </div>
  ))}</>;
}

/** 中间：正在看的这段对话。一个区域都没有时是欢迎页。 */
function ActiveTalk({ app }: { app: AppModel }) {
  const { activeNode: node, activeRegion, capsule, chat, composer, workspace } = app;
  const summary = app.settings?.taskModels?.summary;
  const summaryNote = summary?.provider === 'openai'
    ? `长对话可能把早期内容发送给摘要模板「${summary.profileName ?? summary.model}」${localAddress(summary.baseUrl) ? '。' : '，可能收费。'}`
    : undefined;
  const references = useReferencePicker(app.regions, capsule ? composer.drafts[capsule.id] ?? '' : '', capsule?.id);
  if (!node) {
    return (
      <Welcome
        loading={workspace.nodesLoading || (workspace.regionsLoading && !app.regions.length)}
        error={workspace.nodeError}
        hasRegions={app.regions.length > 0}
        onOpenRegions={() => app.setDrawer('left')}
        onRetry={workspace.load}
      />
    );
  }
  function retry(nodeId: string, requestId?: string) {
    const original = chat.prepareRetry(nodeId, requestId);
    if (!original) return;
    if (!original.ids.length) return original.onConfirm();
    if (!capsule) {
      app.setNotice('这次提问参考过研究区域。收纳后不能再次读取原资料，请另发一问。');
      return;
    }
    references.open(original.prompt, original);
  }
  return (
    <>
    {capsule && references.dialog}
    <ConversationPanel
      node={node}
      nodes={app.nodes}
      messages={chat.messagesByNode[node.id] ?? NO_MESSAGES}
      stream={chat.streams[node.id]}
      loading={chat.loading[node.id] ?? true}
      loadError={chat.loadErrors[node.id]}
      draft={composer.drafts[node.id] ?? ''}
      highlight={app.highlight}
      offline={app.offline}
      modelWait={!app.settings && <ModelPending retry={app.retrySettings} />}
      summaryNote={summaryNote}
      focusRequest={composer.focusRequest}
      onOpenRegions={() => app.setDrawer('left')}
      onOpenTools={() => app.setDrawer('right')}
      onOpenSettings={() => app.setSettingsOpen(true)}
      onNavigate={app.openNode}
      onConfirmVirtual={workspace.confirmVirtual}
      onDraft={(value) => composer.setDraft(node.id, value)}
      onSend={intent => {
        if (!capsule) { app.sendDraft(undefined, intent); return true; }
        if (!references.ready(intent)) return false;
        app.sendDraft(references.selected, intent);
        references.clear();
        return true;
      }}
      onCancel={() => chat.cancel(node.id)}
      onRetryLast={() => retry(node.id)}
      onRetryLoad={app.reloadMessages}
      onQuote={app.quoteText}
      onBranchText={app.branchText}
      onBranch={app.branch}
      onAsk={app.ask}
      onRetry={retry}
      onKnowledge={capsule ? undefined : app.openKnowledge}
      merge={app.merging.side}
      returnAction={node.adoptionVersion && !node.parentId && !node.lockedBy && (
        <ReturnCapsule key={node.id} node={node} count={app.capsules.length} generating={app.generating.has(node.id)}
          onReturn={app.capsuleFlow.withdraw} onAside={() => workspace.place([node.id], 'independent')} />
      )}
      capsule={capsule && {
        regionName: activeRegion?.name, onAdopt: () => app.capsuleFlow.adopt(capsule, activeRegion!.id).land(),
        trigger: references.trigger, selected: references.selected,
      }}
    />
    </>
  );
}
