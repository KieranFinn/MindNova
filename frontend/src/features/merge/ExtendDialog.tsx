import { onPhone } from '../../shared/shell';
import { useState } from 'react';
import { useRead } from '../../shared/useRead';
import { getMessages, previewMerge } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import { quote, shortTitle } from '../../shared/text';
import type { ConversationNode, MergeOption } from '../../shared/types';

interface ExtendDialogProps {
  /** 参考的，和从它继续的。 */
  source: ConversationNode;
  target: ConversationNode;
  onSwap: () => void;
  onExtend: (target: ConversationNode, answerId: string, source: ConversationNode, title: string, draft: string) => void;
  onClose: () => void;
}

const opening = (text: string) => {
  const plain = text.replace(/[#*`>\n]+/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : plain;
};

type Choice = Pick<MergeOption, 'id' | 'text'>;

function choices(name: string, label: string, items: Choice[], selected: Choice | undefined, pick: (item: Choice) => void) {
  return (
    <fieldset className="merge-side">
      <legend>{label}</legend>
      {items.map(item => (
        <label className="merge-option" key={item.id}>
          <span className="merge-choice">
            <input type="radio" name={name} checked={selected?.id === item.id} onChange={() => pick(item)} />
            <span>{item.text}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** 延伸：从一个节点的回答继续，带上另一个节点的一句话当开头。不调用模型，也不替人发送。 */
export function ExtendDialog({ source, target, onSwap, onExtend, onClose }: ExtendDialogProps) {
  const [selected, select] = useState<Choice>();
  const [idea, setIdea] = useState<Choice>();
  const [draft, setDraft] = useState('');
  const { data, error } = useRead([source.id, target.id, target.regionId], async signal => {
    const [messages, preview] = await Promise.all([
      getMessages(target.id, target.regionId, signal),
      previewMerge(target.regionId, [source.id, target.id], signal),
    ]);
    const answers = messages
      .filter(item => item.nodeId === target.id && item.role === 'assistant' && item.status === 'completed')
      .map(({ id, seq, content }) => ({ id, text: `#${seq} ${opening(content)}` }));
    return { answers, ideas: preview.options.filter(option => option.nodeId === source.id) };
  }, '对话读取失败');

  const answer = data && (selected ?? data.answers[data.answers.length - 1]);
  return (
    <Modal title="延伸" wide onClose={onClose}>
      <p>从「{target.title}」的一条回答继续，参考「{source.title}」的一个想法。<button className="text-button branch-button" data-modal-focus onClick={onSwap}>交换方向</button></p>
      {error ? <p role="alert" className="error-text">{error}</p> : !data ? <Thinking late label="正在读取两段对话…" /> : (
        <>
          <div className="merge-body short">
            {choices('answer', `从「${target.title}」的哪条回答继续`, data.answers, answer, select)}
            {choices('idea', `参考「${source.title}」的哪句`, data.ideas, idea, item => {
              setIdea(item);
              setDraft(quote(item.text));
            })}
          </div>
          <label className="merge-draft">
            <span>首问草稿<Hint id="extend.draft" inline>：会放进新分支的输入框，你改好再发送</Hint></span>
            <textarea rows={2} value={draft} placeholder="选上面的一句，或者直接写你想问的" onChange={(event) => setDraft(event.target.value)} />
          </label>
          {onPhone ? (source.adoptionVersion || target.adoptionVersion) && <p className="muted">关联后可能无法退回灵感胶囊。</p> :
          <p className="muted">建立分支会记录对「{source.title}」的参考，即使只手写首问也会保留这条联系。
            {(source.adoptionVersion || target.adoptionVersion) && '有关联的对话可能无法退回灵感胶囊。'}
            只想从回答继续时，请在原回答下点「从这里分支」。</p>}
        </>
      )}
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose}>取消</button>
        <button
          className="button primary" disabled={!answer?.id || !draft.trim()}
          onClick={() => answer && onExtend(target, answer.id, source, shortTitle((idea?.text ?? draft).replace(/^>\s*/, '')), draft)}
        >
          建立分支
        </button>
      </div>
    </Modal>
  );
}
