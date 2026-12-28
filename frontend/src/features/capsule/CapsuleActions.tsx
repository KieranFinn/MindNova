import { useState } from 'react';
import { errorText } from '../../shared/api';
import { Linger } from '../../shared/Linger';
import { Modal } from '../../shared/Modal';
import type { ConversationNode } from '../../shared/types';

interface ReturnProps {
  node: ConversationNode;
  count: number;
  generating: boolean;
  onPark?: () => void;
  onReturn: (node: ConversationNode, requestId: string) => Promise<void>;
}

/** 与删除分开。未核对来源、容量和引用前不移动，以免把别的胶囊顶掉。 */
export function ReturnCapsule({ node, count, generating, onPark, onReturn }: ReturnProps) {
  const [requestId, setRequestId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const full = count >= 20;
  const close = () => setRequestId('');
  const commit = async () => {
    if (!requestId || saving || full) return;
    setSaving(true);
    setError('');
    try {
      await onReturn(node, requestId);
      close();
    } catch (cause) {
      setError(errorText(cause, '暂时无法撤回，请重试'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <button type="button" className="text-button capsule-return" disabled={generating} onClick={() => {
        setError('');
        setRequestId(crypto.randomUUID());
      }}>退回胶囊</button>
      <Linger>
        {requestId && (
          <Modal title="撤回到灵感胶囊" onClose={close} busy={saving}>
            <p>「{node.title}」和原对话会一起回到临时队列。区域回放只保留当时的标题和位置。</p>
            <p className="warning-banner">{full
              ? '灵感胶囊已满 20 条，撤回不会挤掉已有胶囊。请先腾出位置，或把节点拖到自由区。'
              : `队列已有 ${count} / 20 条。临时胶囊满后再添一条，最久没聊的对话会被移除。本区域自由区的内容会长期保留。`}</p>
            {error && <p role="alert" className="error-text">{error}</p>}
            <div className="modal-actions capsule-actions">
              <button className="button secondary" type="button" disabled={saving} onClick={close}>取消</button>
              {(full || error) && onPark && <button className="button secondary" type="button" disabled={saving}
                onClick={() => { close(); onPark(); }}>暂存到自由区</button>}
              <button className="button primary" type="button" disabled={saving || full || generating} onClick={() => void commit()}>
                {saving ? '正在核对…' : '确认撤回'}
              </button>
            </div>
          </Modal>
        )}
      </Linger>
    </>
  );
}

export function ConfirmTransfer({ title, name, onClose, onConfirm }: {
  title: string; name?: string; onClose: () => void; onConfirm: () => void;
}) {
  return (
    <Modal title="确认收纳灵感胶囊" onClose={onClose}>
      <p>「{title}」曾参考研究区域里的知识卡。历史回答可能包含这些资料，会随对话一起放进「{name}」。</p>
      <p>以前的参考权限不会带过去。</p>
      {!name && <p role="alert" className="error-text">目标区域已不存在。</p>}
      <div className="modal-actions">
        <button className="button secondary" type="button" onClick={onClose}>取消</button>
        <button className="button primary" type="button" disabled={!name} onClick={onConfirm}>确认放入</button>
      </div>
    </Modal>
  );
}
