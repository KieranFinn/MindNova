import { useState } from 'react';
import { errorText, previewAbstraction } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import type { AbstractionPreview, ConversationNode, Region } from '../../shared/types';
import { Converge } from './Converge';
import { NameForm } from './NameForm';

export type RootAction = 'peer' | 'abstract';

export function RootActions({ onOpen }: { onOpen: (action: RootAction) => void }) {
  return (
    <>
      <button className="small-button" aria-label="添加同级起点" title="添加同级起点" onClick={() => onOpen('peer')}>＋ 同级</button>
      <button className="small-button" aria-label="抽象" title="从全部起点抽象父主题" onClick={() => onOpen('abstract')}>↑ 抽象</button>
    </>
  );
}

interface RootDialogProps {
  action: RootAction;
  region: Region;
  nodes: Record<string, ConversationNode>;
  offline: boolean;
  onAdd: (region: Region, title: string) => void;
  onAdopt: (region: Region, preview: AbstractionPreview) => void;
  onClose: () => void;
}

export function RootDialog({ action, region, nodes, offline, onAdd, onAdopt, onClose }: RootDialogProps) {
  const [preview, setPreview] = useState<AbstractionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const roots = Object.values(nodes).filter((node) => !node.parentId);
  // 采用之后图谱已经变了，窗口还在退场，标题不能跟着变
  const [titles] = useState(() => roots.map((node) => node.title));

  if (action === 'peer') {
    return (
      <Modal title="添加同级起点" onClose={onClose}>
        <Hint id="root.peer">在「{region.name}」中开启一段独立对话，与现有起点并列。</Hint>
        <NameForm
          className="add-root-form" label="同级主题" placeholder="输入新主题，最多 20 个字"
          submitLabel="创建起点" buttonClass="button primary"
          onSubmit={async (title) => onAdd(region, title)} onDone={onClose}
        />
      </Modal>
    );
  }

  async function proceed() {
    if (busy) return;
    if (preview?.draftId) {
      onClose();
      onAdopt(region, preview); // 图谱马上就长，后台同时去存
      return;
    }
    setBusy(true);
    setError('');
    try {
      setPreview(await previewAbstraction(region.id));
    } catch (cause) {
      setError(errorText(cause, '抽象失败'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="抽象父主题" busy={busy} onClose={onClose}>
      {!preview && (
        <Hint id="abstract.what">{titles.length === 1
          ? '尝试找出更上层的主题，并建议 1～2 个同级方向。虚线表示这些方向还需要你探索。'
          : '寻找能涵盖全部起点的共同主题。找不到明确联系时，起点会保持并列。'}</Hint>
      )}
      <Converge titles={titles} preview={preview} searching={busy && !preview} />
      {!preview && <p className="muted">{offline
        ? '离线演示使用预设示例。采用前图谱保持原样。'
        : '将向当前模型发送各起点的标题和首尾问答摘录。采用前图谱保持原样。'}</p>}
      {preview?.parent && <p className="muted">采用后，原有对话、分支和草稿会保留。各起点之间不共享对话。</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose} disabled={busy}>{preview && !preview.parent ? '关闭' : '取消'}</button>
        {(!preview || preview.draftId) && (
          <button className="button primary" disabled={busy} aria-busy={busy} onClick={() => void proceed()}>
            {preview ? '采用抽象' : busy ? '正在寻找联系…' : '开始抽象'}
          </button>
        )}
      </div>
    </Modal>
  );
}
