import { useState } from 'react';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { ConversationNode, MergeOption } from '../../shared/types';
import { SourceTalk, type Spot } from './SourceTalk';

/** 正在挑的这一次。没生成之前只在界面里，关掉就没了。 */
export interface MergeSession {
  sources: [ConversationNode, ConversationNode];
  draftId: string;
  options: MergeOption[];
  /** 哪一边太长，模型只读了最近几轮。 */
  partial: string[];
  loading: 'local' | 'model' | null;
  error: string;
  picked: string[];
  question: string;
}

const KINDS: Record<MergeOption['kind'], string> = {
  excerpt: '', knowledge: '知识', question: '问题', conclusion: '结论', method: '方法', limit: '限制', open: '没定论',
};
const DRAFT = 'draft';

interface MergeDialogProps {
  session: MergeSession;
  offline: boolean;
  onPick: (id: string) => void;
  onQuestion: (text: string) => void;
  onLoad: (withModel: boolean) => void;
  onGenerate: () => void;
  onClose: () => void;
}

/** 融合：两边各挑几条，写成一个新节点的开头。勾选不发请求，只有“生成融合节点”和“请模型提炼”会用到模型。 */
export function MergeDialog({ session, offline, onPick, onQuestion, onLoad, onGenerate, onClose }: MergeDialogProps) {
  const { sources, options, partial, loading, error, picked, question } = session;
  const [tab, setTab] = useState(DRAFT);
  const [spot, setSpot] = useState<Spot | null>(null);
  const sides = sources.map((node) => ({ node, own: options.filter((option) => option.nodeId === node.id) }));
  const missing = sides.filter(({ own }) => !own.some((option) => picked.includes(option.id)));

  const look = (option: MergeOption) => {
    const [quote] = option.quotes;
    setSpot({ messageId: quote.messageId, quote: quote.quote, at: Date.now() });
    setTab(option.nodeId);
  };

  return (
    <Modal title="融合" wide onClose={onClose}>
      <div className="merge-tabs" role="tablist" aria-label="来源和草稿">
        {sources.map((node) => (
          <button key={node.id} role="tab" aria-selected={tab === node.id} onClick={() => { setSpot(null); setTab(node.id); }}>
            <span>{node.title}</span><small>只读</small>
          </button>
        ))}
        <button role="tab" aria-selected={tab === DRAFT} onClick={() => setTab(DRAFT)}><span>融合草稿</span></button>
      </div>
      <div className="merge-body" role="tabpanel">
        {tab !== DRAFT ? <SourceTalk key={tab} nodeId={tab} spot={spot} /> : (
          <>
            <Hint id="merge.pick">从两边各挑几条想带走的。没挑的不会带进新节点，原来两个节点都留着。</Hint>
            {!loading && options.length > 0 && (
              <div className="merge-ask">
                <button className="text-button branch-button" onClick={() => onLoad(true)}>请模型提炼要点</button>
                <span className="muted">{offline ? '离线演示只给示例。' : '会把两段对话发给模型，调用一次。'}</span>
              </div>
            )}
            {error && (
              <div className="inline-error" role="alert"><span>{error}</span><button onClick={() => onLoad(false)}>重新读取</button></div>
            )}
            {loading ? <Thinking late={loading === 'local'} label={loading === 'model' ? '正在请模型提炼要点…' : '正在读取两段对话…'} /> : sides.map(({ node, own }) => (
              <fieldset className="merge-side" key={node.id}>
                <legend>来自「{node.title}」</legend>
                {own.map((option) => (
                  <div className="merge-option" key={option.id}>
                    <label>
                      <input type="checkbox" checked={picked.includes(option.id)} onChange={() => onPick(option.id)} />
                      <span>{KINDS[option.kind] && <em>{KINDS[option.kind]}</em>}{option.text}</span>
                    </label>
                    {option.quotes[0] && <button className="text-button" onClick={() => look(option)}>看第 {option.quotes[0].seq} 条</button>}
                  </div>
                ))}
                {partial.includes(node.id) && <p className="muted">这段对话太长，模型只读了最近几轮。</p>}
              </fieldset>
            ))}
          </>
        )}
      </div>
      <input
        className="merge-question" aria-label="想用它们弄清什么" placeholder="想用它们弄清什么？可以不写"
        maxLength={200} value={question} onChange={(event) => onQuestion(event.target.value)}
      />
      <div className="modal-actions merge-actions">
        <p className="muted">{missing.length
          ? `还要从${missing.map(({ node }) => `「${node.title}」`).join('和')}里挑至少一条。`
          : `已选 ${picked.length} 条，只把它们发给模型，调用一次。之后两个来源只能看，消解了再继续。`}</p>
        <button className="button secondary" onClick={onClose}>取消</button>
        <button className="button primary" disabled={Boolean(loading) || missing.length > 0} onClick={onGenerate}>生成融合节点</button>
      </div>
    </Modal>
  );
}
