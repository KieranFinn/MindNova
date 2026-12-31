import { useEffect, useRef, useState } from 'react';
import { useLeaving } from '../../shared/Linger';
import { localAddress, originOf } from '../../shared/profileTemplate';
import { ApiError, errorText, previewAbstraction } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { onPhone, realModelOnly } from '../../shared/shell';
import { LEAF_ONLY, parentIds } from '../../shared/structureGuard';
import type { AbstractionPreview, ConversationNode, ModelSettings, Region } from '../../shared/types';
import { ModelPending } from '../settings/ModelPending';
import { Converge } from './Converge';
import type { SpaceViewProps } from '../../app/useSpaceActions';
import { NameForm } from '../../shared/NameForm';

export type RootAction = 'peer' | 'abstract';

/** 思维脉络和星图对同一区域的导航约定。 */
export interface RegionNavigation extends SpaceViewProps {
  regionId: string;
  nodes: Record<string, ConversationNode>;
  onRootAction: (action: RootAction) => void;
  onSelect: (nodeId: string) => void;
}

export function RootActions({ onOpen }: { onOpen: (action: RootAction) => void }) {
  return (
    <>
      <button className="small-button" aria-label="新思路" title="新思路" onClick={() => onOpen('peer')}>{onPhone ? '＋新思路' : '＋ 新思路'}</button>
      <Induct onOpen={() => onOpen('abstract')} />
    </>
  );
}

function Induct({ onOpen }: { onOpen: () => void }) {
  return <button className="small-button" aria-label="向上归纳" title="归纳上层主题" onClick={onOpen}>{onPhone ? '↑ 归纳' : '↑ 向上归纳'}</button>;
}

interface RootDialogProps {
  action: RootAction;
  region: Region;
  nodes: Record<string, ConversationNode>;
  model?: Pick<ModelSettings, 'provider' | 'model' | 'baseUrl'> | null;
  retrySettings?: () => void;
  onRefresh: () => Promise<void>;
  onAdd: (region: Region, title: string) => void;
  hint?: {text?:string; partial?:boolean};
  onAdopt: (region: Region, preview: AbstractionPreview) => void;
  onClose: () => void;
}

export function RootDialog({ action, region, nodes, model, retrySettings, onRefresh, onAdd, onAdopt, onClose, hint }: RootDialogProps) {
  const [preview, setPreview] = useState<AbstractionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const roots = Object.values(nodes).filter((node) => !node.parentId);
  const remote = model?.provider === 'openai' && !localAddress(model.baseUrl);
  const [submitted, setSubmitted] = useState<string[]>();
  const titles = submitted ?? roots.map((node) => node.title);
  const request = useRef<AbortController | null>(null);
  const leaving = useLeaving();
  useEffect(() => {
    if (leaving) request.current?.abort();
    return () => request.current?.abort();
  }, [leaving]);
  const close = () => {
    request.current?.abort();
    onClose();
  };

  if (action === 'peer') {
    return (
      <Modal title="新思路" onClose={onClose}>
        <Hint id="root.peer">在「{region.name}」中开启一段独立对话。以后可以拖动它，决定归到哪里。</Hint>
        <NameForm
          className="add-root-form" label="思路名称" placeholder="输入新主题，最多 20 个字" hint={hint}
          submitLabel="开始对话" buttonClass="button primary"
          onSubmit={async (title) => onAdd(region, title)} onDone={onClose}
        />
      </Modal>
    );
  }

  const parents = parentIds(nodes);
  const blocked = roots.find(root => parents.has(root.id));
  async function proceed() {
    if (busy || request.current || blocked) return;
    if (preview?.draftId) {
      onClose();
      onAdopt(region, preview); // 图谱马上就长，后台同时去存
      return;
    }
    const mine = new AbortController();
    request.current = mine;
    setBusy(true);
    setError('');
    setSubmitted(titles);
    try {
      const proposal = await previewAbstraction(region.id, roots, mine.signal);
      if (!mine.signal.aborted) setPreview(proposal);
    } catch (cause) {
      if (mine.signal.aborted) return;
      setError(errorText(cause, '归纳失败'));
      if (cause instanceof ApiError && cause.status === 409) await onRefresh();
      setSubmitted(undefined);
    } finally {
      request.current = null;
      if (!mine.signal.aborted) setBusy(false);
    }
  }

  return (
    <Modal title="向上归纳" onClose={close}>
      {blocked ? <p role="status">起点「{blocked.title}」有子节点，不能整体归到新上层。{LEAF_ONLY}</p> : !preview && (
        <Hint id="abstract.what">{titles.length === 1
          ? '尝试找出更上层的主题，并建议 1～2 个相关方向。虚线表示这些方向还需要你探索。'
          : '寻找能涵盖全部起点的共同主题。找不到明确联系时，起点会保持并列。'}</Hint>
      )}
      <Converge titles={titles} preview={preview} searching={busy && !preview} />
      {!blocked && !preview && !model && <ModelPending retry={retrySettings} />}
      {!onPhone && !blocked && !preview && model && <p className="muted">{model.provider === 'fake'
        ? (realModelOnly ? '请先在设置中连接模型。' : '离线演示使用预设示例。采用前图谱保持原样。')
        : `向${remote ? '远程' : '本机'}模型 ${model.model}（${originOf(model.baseUrl)}）发送以上 ${titles.length} 个起点的标题和首尾问答摘录。最多调用 1 次${remote ? '，可能收费' : ''}。可点「停止归纳」中止，采用前图谱保持原样。`}</p>}
      {!onPhone && preview?.parent && <p className="muted">采用后，原有对话、分支和草稿会保留。各起点之间不共享对话。</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="modal-actions">
        <button className="button secondary" onClick={close}>{busy ? '停止归纳' : preview && !preview.parent ? '关闭' : '取消'}</button>
        {(!preview || preview.draftId) && (
          <button className="button primary" data-modal-focus disabled={!!blocked || busy || !roots.length || !model || (realModelOnly && model.provider === 'fake' && !preview)} aria-busy={busy} data-searching={busy && !preview || undefined} onClick={() => void proceed()}>
            {preview ? '采用归纳' : busy ? '正在归纳…' : '开始归纳'}
          </button>
        )}
      </div>
    </Modal>
  );
}
