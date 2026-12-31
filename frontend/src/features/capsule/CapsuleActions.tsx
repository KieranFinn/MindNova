import { useState } from 'react';
import { errorText } from '../../shared/api';
import { RECENT_COUNT } from '../../shared/capsule';
import { LEAF_ONLY } from '../../shared/structureGuard';
import { Linger } from '../../shared/Linger';
import { Modal } from '../../shared/Modal';
import type { ConversationNode } from '../../shared/types';

interface ReturnProps {
  node: ConversationNode;
  count: number;
  generating: boolean;
  hasChildren: boolean;
  onPark?: () => void;
  onReturn: (node: ConversationNode, requestId: string) => Promise<void>;
}

/** 核对收纳与引用。退回只移动原节点，不改变其他胶囊。 */
export function ReturnCapsule({ node, count, generating, hasChildren, onPark, onReturn }: ReturnProps) {
  const [requestId, setRequestId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const close = () => setRequestId('');
  const commit = async () => {
    if (!requestId || saving || hasChildren) return;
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
      <button type="button" className="text-button capsule-return" disabled={generating || hasChildren} title={hasChildren ? LEAF_ONLY : undefined} onClick={() => {
        setError('');
        setRequestId(crypto.randomUUID());
      }}>退回胶囊</button>
      <Linger>
        {requestId && (
          <Modal title="撤回到灵感胶囊" onClose={close} busy={saving}>
            <p>「{node.title}」会带着原对话和草稿回到灵感胶囊。区域回放只保留当时的标题和位置。</p>
            {count >= RECENT_COUNT && <p className="notice-banner">已有的 {count} 条胶囊都会保留。最近 {RECENT_COUNT} 条之前的对话可以在「更早的灵感」里查找。</p>}
            {error && <p role="alert" className="error-text">{error}</p>}
            {hasChildren && <p role="alert">{LEAF_ONLY}</p>}
            <div className="modal-actions capsule-actions">
              <button className="button secondary" type="button" disabled={saving} onClick={close}>取消</button>
              {error && onPark && !hasChildren && <button className="button secondary" type="button" disabled={saving}
                onClick={() => { close(); onPark(); }}>暂存到自由区</button>}
              <button className="button primary" type="button" disabled={saving || generating || hasChildren} onClick={() => void commit()}>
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
