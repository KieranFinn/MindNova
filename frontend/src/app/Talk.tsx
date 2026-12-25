import { ConversationPanel } from '../features/conversation/ConversationPanel';
import type { Message } from '../shared/types';
import type { AppModel } from './useApp';
import { Welcome } from './Welcome';

const NO_MESSAGES: Message[] = [];

/** 中间：正在看的这段对话。一个区域都没有时是欢迎页。 */
export function Talk({ app }: { app: AppModel }) {
  const { activeNode: node, activeRegion, capsule, chat, composer, workspace } = app;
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
  return (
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
      focusRequest={composer.focusRequest}
      onOpenRegions={() => app.setDrawer('left')}
      onOpenTools={() => app.setDrawer('right')}
      onOpenSettings={() => app.setSettingsOpen(true)}
      onNavigate={app.openNode}
      onConfirmVirtual={workspace.confirmVirtual}
      onDraft={(value) => composer.setDraft(node.id, value)}
      onSend={app.sendDraft}
      onCancel={() => chat.cancel(node.id)}
      onRetryLast={() => chat.retry(node.id)}
      onRetryLoad={app.reloadMessages}
      onQuote={app.quoteText}
      onBranchText={app.branchText}
      onBranch={app.branch}
      onAsk={app.ask}
      onRetry={chat.retry}
      onKnowledge={capsule ? undefined : app.openKnowledge}
      merge={app.merging.side}
      capsule={capsule && { regionName: activeRegion?.name, onAdopt: () => app.capsuleFlow.adopt(capsule, activeRegion!.id).land() }}
    />
  );
}
