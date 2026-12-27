import { useState } from 'react';
import { CopyButton } from '../shared/CopyButton';
import { Modal } from '../shared/Modal';
import type { useComposer } from './useComposer';

type Unsent = Pick<ReturnType<typeof useComposer>, 'unsent' | 'discard' | 'setFinding'>;

/** 不展示在错误提示里。只由用户打开、复制，不替用户选择另一个对话或再次发送。 */
export function UnsentDrafts({ unsent, discard, setFinding }: Unsent) {
  const [removing, setRemoving] = useState('');
  const entries = Object.entries(unsent);
  return (
    <Modal title="未发送的草稿" onClose={() => setFinding(false)}>
      <p>新节点没有保存成功。这些文字只暂存在当前窗口，关闭窗口前请复制留存。</p>
      {entries.map(([id, text], i) => (
        <section className="unsent-item" key={id}>
          <textarea aria-label={`未发送的草稿 ${i + 1}`} rows={4} readOnly value={text} />
          <div className="modal-actions">
            {removing === id ? (
              <>
                <button className="button secondary" onClick={() => setRemoving('')}>取消</button>
                <button className="button danger-button" onClick={() => {
                  setRemoving('');
                  if (entries.length === 1) setFinding(false);
                  discard(id);
                }}>确认删除</button>
              </>
            ) : (
              <>
                <button className="text-button" onClick={() => setRemoving(id)}>删除草稿</button>
                <CopyButton label="复制草稿" text={() => text} className="button primary" />
              </>
            )}
          </div>
        </section>
      ))}
    </Modal>
  );
}
