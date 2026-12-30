import { onPhone } from '../../shared/shell';
import { Companion } from '../companion/Companion';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Hint } from '../../shared/Hint';
import { PaneButton, SearchButton, type Panes } from '../../shared/PaneButton';
import { Linger } from '../../shared/Linger';
import { useEvent } from '../../shared/useEvent';
import { quote } from '../../shared/text';
import { useAppStore } from '../../shared/store';
import { FigureContext, useFigures } from '../interactive/conversation';
import { DiagramDialog } from '../panels';
import type { ConversationNode, DiagramSelection, FigureIntent, Message } from '../../shared/types';
import { Thinking } from '../../shared/Thinking';
import { ancestorPath } from '../graph/layout';
import { HeldBar, MergeCard, type MergeSide } from '../merge/MergeCard';
import { Composer, type ComposerControls } from './Composer';
import { ContextBar } from './ContextBar';
import { MessageList, type ThreadProps } from './MessageList';
import { PathDialog, PathTrail } from './PathTrail';
import { useEstimate } from './useEstimate';
import { usePrivateNode } from '../research/usePrivateNode';
import { PrivateReading, type QuoteSummary } from '../research/PrivateReading';
import type { IntentEngine } from '../intent/useIntentEngine';
import { BranchComposer, Original } from '../intent/BranchComposer';

const SETTINGS_ERRORS = new Set(['llm_not_configured', 'llm_auth_failed', 'llm_forbidden', 'llm_no_balance', 'llm_model_not_found', 'profiles_changed']);

interface ConversationPanelProps extends ThreadProps, ComposerControls {
  drift?: { banner:ReactNode; pulse?:1|2; pending:boolean };
  nodes: Record<string, ConversationNode>;
  parked?: boolean;
  intentEngine?: IntentEngine;
  draft: string;
  panes: Panes;
  onConfirmVirtual: (node: ConversationNode) => void;
  onDraft: (value: string) => void;
  onSend: (intent: FigureIntent) => boolean;
  /** 打开的是灵感胶囊；regionName 是现在打开的区域，可以直接放进去。 */
  capsule?: { regionName?: string; onAdopt: () => void };
  returnAction?: ReactNode;
  backLink?: ReactNode;
  /** 这个节点和融合有关时才有。 */
  merge?: MergeSide;
}

export function ConversationPanel(props: ConversationPanelProps) {
  const { node, nodes, stream, capsule, merge, onNavigate } = props;
  const held = merge?.kind === 'held';
  const engine = props.intentEngine;
  const figures = useFigures({
    nodeId: node.id, regionId: node.regionId, messages: props.messages, held, draft: props.draft, onSend: props.onSend,
    generating: stream?.status === 'generating', parked: props.parked,
    locked: stream?.status === 'generating' ? stream.figureIntent?.figure?.id : undefined,
  });
  const [diagram, setDiagram] = useState<{ id: string; selection?: DiagramSelection }>();
  const [showingPath, setShowingPath] = useState(false);
  const showPath = useEvent(() => setShowingPath(true));
  useEffect(() => { setDiagram(undefined); setShowingPath(false); }, [node.id]);
  const showDiagram = useEvent((selection?: DiagramSelection) => setDiagram({ id: node.id, selection }));
  const showTool = !node.virtual && !capsule && merge?.kind !== 'writing' && !props.loading && !props.loadError;
  const readOnly = held || stream?.status === 'generating';
  const path = useMemo(() => (nodes[node.id] ? ancestorPath(nodes, node.id) : [node]), [node, nodes]);
  const parent = node.parentId ? nodes[node.parentId] : undefined;
  // 从上级的哪句回答分出来的；抽象归拢的没有
  const through = node.sources.find((source) => source.sourceId === node.parentId)?.through;
  // 延伸时参考的那个；它的对话这里看不到，只说明有关
  const reference = nodes[node.sources.find((source) => source.kind === 'related')?.sourceId ?? ''];
  const answered = node.virtual && props.messages.some((item) => item.role === 'assistant' && item.status === 'completed');
  const answering = stream?.status === 'generating' || props.messages.some(item => item.status === 'generating');
  const exploring = node.virtual && !props.loading && !props.loadError && !answering;
  // 问题已随图谱到达。新方向点开就能补全，无须等消息清单。发送、确认仍等最新对话。
  const suggest = node.virtual && !node.rounds && !answered && !answering;
  const [reading, openReading] = useState<string>();
  const hasChat = !!props.messages.length || answering || !!props.loadError || (props.loading && !!node.rounds);
  const requested = !hasChat || (reading === node.id && !answering);
  const research = usePrivateNode(node, !capsule && !node.virtual && !props.parked && !merge, requested);
  const showReading = requested && (research.pending || !!research.page);
  const branch = !showReading && !answering && !held && merge?.kind !== 'writing' ? engine?.pad : undefined;
  const suggestNext = !node.virtual && !showReading && !answering && !figures.attached && !props.loading
    && !props.loadError && !stream?.error && !props.inspiration;
  const opening = engine?.opening && props.draft.startsWith(engine.opening.prefix) ? engine.opening : undefined;
  const prefix = opening?.prefix ?? '';
  useEffect(() => { openReading(undefined); }, [node.id, node.regionId, answering, props.highlight]);
  const addSummary: QuoteSummary = useEvent((page, entry) => {
    const selected = useAppStore.getState();
    if (!showReading || props.loading || props.loadError || held || page !== research.page ||
        selected.activeNodeId !== page.nodeId || selected.activeRegionId !== page.regionId ||
        !page.items.includes(entry) || !entry.summary.trim()) return false;
    const text = quote(entry.summary);
    if (!props.draft.includes(text.trimEnd())) {
      props.onDraft(props.draft + (props.draft ? '\n\n' : '') + text);
    }
    return true;
  });

  return (
    <main className="conversation-panel">
      <header className="conversation-header">
        <div className="header-side"><PaneButton side="left" panes={props.panes} />
        <div className="conversation-title">
          <PathTrail path={path} onChoose={onNavigate} onOpen={showPath} />
          <span className="depth-label">
            {node.virtual && (answered ? '待确认 · ' : '待探索 · ')}
            {merge?.kind === 'writing' ? '正在融合' : capsule ? '灵感胶囊' : node.depth ? `第 ${node.depth} 层分支` : node.mergeId ? '由融合而来' : '起点'}
            {node.rounds > 0 && ` · ${node.rounds} 轮对话`}
            {research.available && ' · 本机只读资料 · 不自动发给模型'}
          </span>
        </div></div>
        {!props.parked && <Companion active={!onPhone || props.panes.drawer!=='left'}/>}
        <div className="header-side">
          {props.returnAction}
          <SearchButton panes={props.panes} />
          <PaneButton side="right" panes={props.panes} />
        </div>
      </header>
      {props.backLink}

      <Linger>
        {showingPath && (
          <PathDialog path={path} onClose={() => setShowingPath(false)} onChoose={id => {
            setShowingPath(false);
            if (id !== node.id) onNavigate(id);
          }} />
        )}
      </Linger>

      {capsule && (!onPhone || capsule.regionName) && (
        <div className="source-banner">
          {!onPhone && <span>
            独立保存，不属于任何区域。
            <Hint id="capsule.keep" inline>收进区域后可以分支。</Hint>
          </span>}
          {capsule.regionName && <button onClick={capsule.onAdopt}>放进「{capsule.regionName}」→</button>}
        </div>
      )}
      {parent && through && (
        <div className="source-banner">
          <span>来源：{parent.title} 的回答</span>
          {reference && <button onClick={() => onNavigate(reference.id)}>参考了「{reference.title}」↗</button>}
          <button onClick={() => onNavigate(parent.id, through)}>回到来源回答 ↑</button>
        </div>
      )}
      {parent && !node.virtual && !through && !node.legacyUnanchored && !research.available && (
        <div className="source-banner">
          <span>这里的对话与上层主题相互独立。</span>
          <button onClick={() => onNavigate(parent.id)}>回到上层 ↑</button>
        </div>
      )}
      {node.legacyUnanchored && (
        <div className="warning-banner">这是旧版没有记录分叉位置的节点。可以正常对话，但不会去猜它该继承父节点的哪些内容。</div>
      )}

      {research.available && (hasChat || research.failed) && <div className="rn-notice">
        {research.failed ? <>
          <span role="alert">资料暂时无法读取，仍可对话。</span>
          <button type="button" className="text-button" onClick={() => { openReading(node.id); research.refresh(); }}>重新读取</button>
        </> : <>
          <span>本节点 · {node.researchCount} 条研究资料</span>
          <button className="text-button" type="button" disabled={answering} aria-expanded={showReading}
            onClick={() => openReading(showReading ? undefined : node.id)}>{showReading ? '返回对话' : '查看研究资料'}</button>
        </>}
      </div>}
      <div className="rn-slot" data-reading={showReading || undefined}>
      {(research.page || research.pending) && <PrivateReading key={node.regionId + '/' + node.id} active={showReading}
        page={research.page} nodes={nodes} onNavigate={onNavigate}
        onQuote={showReading && !props.loading && !props.loadError && !held ? addSummary : undefined} />}
      {merge?.kind === 'writing' ? (
        <div className="merge-writing">
          <Thinking label={`正在把挑好的 ${merge.count} 条写成一段开头…`} />
          <button className="button secondary" onClick={merge.onStop}>停止</button>
        </div>
      ) : <FigureContext.Provider value={figures.connection}><MessageList
        node={node}
        messages={props.messages}
        stream={stream}
        loading={props.loading}
        loadError={props.loadError}
        hideEmpty={research.pending || !!research.page}
        highlight={props.highlight}
        reading={props.reading}
        onRetryLoad={props.onRetryLoad}
        onQuote={props.onQuote}
        onDiagram={showTool && !readOnly ? showDiagram : undefined}
        canBranch={!node.virtual && !capsule && !held}
        answering={answering}
        readOnly={held}
        opening={merge?.kind === 'born' && merge.merge && <MergeCard {...merge} merge={merge.merge} />}
        trigger={engine?.trigger}
        onAsk={props.onAsk}
        onRetry={props.onRetry}
        modelVersion={props.modelVersion}
        onRepair={props.onRepair}
        onNavigate={onNavigate}
      /></FigureContext.Provider>}
      </div>
      {exploring && answered && parent && (
        <ConfirmLink key={node.id} parentTitle={parent.title} onConfirm={() => props.onConfirmVirtual(node)} />
      )}
      {held && <HeldBar {...merge} />}
      {branch && <BranchComposer key={branch.key} pad={branch} controls={props} note={engine?.trigger.note} />}
      {!branch && !held && merge?.kind !== 'writing' && (
        <Load key={`load-${node.regionId}-${node.id}-${node.adoptionVersion ?? 0}`}
          nodeId={node.id} question={props.draft} messages={props.messages} loading={props.loading}
          demo={onPhone && props.offline && !props.modelWait ? () => props.onOpenSettings('model') : undefined}
          studyRegion={capsule || props.modelWait || props.parked || props.loadError ? undefined : node.regionId}
          intent={figures.intent} onNavigate={onNavigate} />
      )}
      {!branch && !held && merge?.kind !== 'writing' && props.drift?.banner}
      {!branch && !held && merge?.kind !== 'writing' && <Composer
        phoneDraft={props.phoneDraft}
        pulse={props.drift?.pulse}
        intent={suggestNext && (!engine?.opening || opening) ? engine?.inline : undefined}
        source={opening && <Original text={opening.original} selected={!!prefix} />}
        disclosure={suggestNext ? engine?.disclosure : undefined}
        references={figures.attached && figures.choice}
        mode={!figures.attached && !suggest && figures.choice}
        value={props.draft.slice(prefix.length)}
        suggestedQuestion={suggest ? node.suggestedQuestion : null}
        inspiration={!capsule && !node.virtual && !figures.attached ? props.inspiration : undefined}
        waitingForHistory={!!props.drift?.pending || (node.virtual === true && !exploring)}
        generating={stream?.status === 'generating'}
        error={stream?.returned ? stream.error : undefined}
        settingsError={SETTINGS_ERRORS.has(stream?.errorCode ?? '')}
        offline={props.offline}
        modelWait={props.modelWait}
        summaryNote={props.summaryNote}
        focusRequest={props.focusRequest + figures.focus}
        onChange={value => props.onDraft(prefix + value)}
        onSend={figures.send}
        onCancel={props.onCancel}
        onOpenSettings={props.onOpenSettings}
      />}
      <Linger>
        {showTool && diagram?.id === node.id && (
          <DiagramDialog key={node.id} nodeId={node.id} messages={props.messages} selection={diagram.selection}
            readOnly={readOnly} onNavigate={onNavigate} onClose={() => setDiagram(undefined)} />
        )}
      </Linger>
    </main>
  );
}

function ConfirmLink({ parentTitle, onConfirm }: { parentTitle: string; onConfirm: () => void }) {
  return (
    <div className="confirm-link">
      <p>仍与「{parentTitle}」有关吗？</p>
      <button type="button" className="button primary" onClick={onConfirm}>确认关联</button>
    </div>
  );
}

/** 单独一块：算好了只重画这一行，不连累整段对话。 */
function Load({ nodeId, question, messages, loading, onNavigate, intent, studyRegion, demo }: {
  demo?: () => void;
  loading: boolean;
  studyRegion?: string;
  intent: FigureIntent;
  nodeId: string; question: string; messages: Message[]; onNavigate: (nodeId: string, messageId?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const last = messages[messages.length - 1];
  const version = loading ? undefined : `${messages.length}:${last?.id}:${last?.revision}:${last?.status}`;
  const estimate = useEstimate(nodeId, question.trim(), version, intent, open);
  const access = demo && <button type="button" className="demo-mode" aria-label="离线演示，回答为占位内容，接入真正的模型"
    onClick={demo}>离线演示</button>;
  if (!estimate) return (access || estimate === undefined) ? <div className="context-bar">{access}</div> : null;
  return <ContextBar nodeId={nodeId} studyRegion={studyRegion} estimate={estimate} access={access} onNavigate={onNavigate}
    open={open} setOpen={setOpen} messages={messages} question={question.trim()} />;
}
