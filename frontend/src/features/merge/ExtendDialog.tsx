import { useEffect, useState } from 'react';
import { errorText, getMessages, previewMerge } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import { quote, shortTitle } from '../../shared/text';
import type { ConversationNode, MergeOption, Message } from '../../shared/types';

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
  return Array.from(plain).length > 60 ? `${Array.from(plain).slice(0, 60).join('')}…` : plain;
};

/** 延伸：从一个节点的回答继续，带上另一个节点的一句话当开头。不调用模型，也不替人发送。 */
export function ExtendDialog({ source, target, onSwap, onExtend, onClose }: ExtendDialogProps) {
  const [answers, setAnswers] = useState<Message[] | null>(null);
  const [ideas, setIdeas] = useState<MergeOption[]>([]);
  const [error, setError] = useState('');
  const [answerId, setAnswerId] = useState('');
  const [ideaId, setIdeaId] = useState('');
  const [draft, setDraft] = useState('');

  useEffect(() => {
    const reading = new AbortController();
    Promise.all([getMessages(target.id, target.regionId), previewMerge(target.regionId, [source.id, target.id], reading.signal)]).then(([messages, preview]) => {
      if (reading.signal.aborted) return;
      const done = messages.filter((item) => item.role === 'assistant' && item.status === 'completed');
      setAnswers(done);
      setAnswerId(done[done.length - 1]?.id ?? '');
      setIdeas(preview.options.filter((option) => option.nodeId === source.id));
    }, (cause) => { if (!reading.signal.aborted) setError(errorText(cause, '对话读取失败')); });
    return () => reading.abort();
  }, [source.id, target.id, target.regionId]);

  const idea = ideas.find((option) => option.id === ideaId);
  return (
    <Modal title="延伸" wide onClose={onClose}>
      <p>从「{target.title}」的一条回答继续，参考「{source.title}」的一个想法。<button className="text-button branch-button" onClick={onSwap}>交换方向</button></p>
      {error ? <p role="alert" className="error-text">{error}</p> : !answers ? <Thinking late label="正在读取两段对话…" /> : (
        <div className="merge-body short">
          <fieldset className="merge-side">
            <legend>从「{target.title}」的哪条回答继续</legend>
            {answers.map((answer) => (
              <label className="merge-option" key={answer.id}>
                <span className="merge-choice">
                  <input type="radio" name="answer" checked={answer.id === answerId} onChange={() => setAnswerId(answer.id)} />
                  <span>#{answer.seq} {opening(answer.content)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="merge-side">
            <legend>参考「{source.title}」的哪句</legend>
            {ideas.map((option) => (
              <label className="merge-option" key={option.id}>
                <span className="merge-choice">
                  <input
                    type="radio" name="idea" checked={option.id === ideaId}
                    onChange={() => { setIdeaId(option.id); setDraft(quote(option.text)); }}
                  />
                  <span>{option.text}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
      )}
      {answers && (
        <label className="merge-draft">
          <span>首问草稿<Hint id="extend.draft" inline>：会放进新分支的输入框，你改好再发送</Hint></span>
          <textarea rows={2} value={draft} placeholder="选上面的一句，或者直接写你想问的" onChange={(event) => setDraft(event.target.value)} />
        </label>
      )}
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose}>取消</button>
        <button
          className="button primary" disabled={!answerId || !draft.trim()}
          onClick={() => onExtend(target, answerId, source, shortTitle((idea?.text ?? draft).replace(/^>\s*/, '')), draft)}
        >
          建立分支
        </button>
      </div>
    </Modal>
  );
}
