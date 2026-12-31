import { onPhone } from '../../shared/shell';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Rail } from '../../shared/Rail';
import { Hint } from '../../shared/Hint';
import { realModelOnly } from '../../shared/shell';
import { Modal } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import type { ConversationNode, Evidence, MergeOption, MergePreview } from '../../shared/types';
import { SourceTalk } from './SourceTalk';

/** 正在挑的这一次。没生成之前只在界面里，关掉就没了。 */
export interface MergeSession {
  sources: [ConversationNode, ConversationNode];
  draftId: string;
  recipient?: MergePreview['recipient'];
  options: MergeOption[];
  turns: MergePreview['sources'];
  distilled: boolean;
  loading: 'local' | 'model' | null;
  error: string;
  picked: string[];
  question: string;
}

const KINDS: Record<MergeOption['kind'], string> = {
  excerpt: '', question: '问题', conclusion: '结论', method: '方法', limit: '限制', open: '没定论',
};
const DRAFT = 'draft';

interface MergeDialogProps {
  session: MergeSession;
  onPick: (id: string) => void;
  onQuestion: (text: string) => void;
  onLoad: (recent?: number[]) => void;
  onGenerate: () => void;
  onClose: () => void;
}

/** 融合：两边各挑几条，写成一个新节点的开头。勾选不发请求，只有“生成融合节点”和“请模型提炼”会用到模型。 */
export function MergeDialog({ session, onPick, onQuestion, onLoad, onGenerate, onClose }: MergeDialogProps) {
  const { sources, recipient, options, turns, distilled, loading, error, picked, question } = session;
  const disconnected = realModelOnly && recipient?.offline;
  const [tab, setTab] = useState(DRAFT);
  const [spot, setSpot] = useState<Evidence | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const prefix = useId();
  const tabs = useRef<HTMLDivElement>(null);
  const ids = [...sources.map(({ id }) => id), DRAFT];
  const sides = sources.map((node) => ({
    node, own: options.filter((option) => option.nodeId === node.id), scope: turns.find((source) => source.nodeId === node.id),
  }));
  // 失败或停止后会重新打开组件；保留上一次实际读取的范围，避免再次提炼意外扩大到全部。
  const limits = sides.map(({ node, scope }) => Number(counts[node.id] ?? scope?.turnsRead));
  const invalid = limits.some((limit, i) => !Number.isInteger(limit) || limit < 1 || limit > (sides[i].scope?.turns ?? 0));
  const missing = sides.filter(({ own }) => !own.some((option) => picked.includes(option.id)));

  const switchTab = (index: number, quote?: Evidence) => {
    setSpot(quote ?? null);
    setTab(ids[index]);
    tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({ preventScroll: true });
  };
  const move = (event: KeyboardEvent) => {
    const index = ids.indexOf(tab);
    const next = { Home: 0, End: ids.length - 1, ArrowRight: index + 1, ArrowLeft: index - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    switchTab((next + ids.length) % ids.length);
  };

  return (
    <Modal title="融合" wide onClose={onClose}>
      <Rail ref={tabs} className="merge-tabs" role="tablist" aria-label="来源和草稿" onKeyDown={move}>
        {ids.map((key, i) => (
          <button key={key} id={prefix + i} role="tab" aria-selected={tab === key} aria-controls={prefix + 'body'}
            tabIndex={tab === key ? 0 : -1} onClick={() => switchTab(i)}>
            <span>{sources[i]?.title ?? '融合草稿'}</span>{key !== DRAFT && <small>只读</small>}
          </button>
        ))}
      </Rail>
      <div className="merge-body" role="tabpanel" id={prefix + 'body'} aria-labelledby={prefix + ids.indexOf(tab)} tabIndex={0}>
        {tab !== DRAFT ? <SourceTalk key={tab} nodeId={tab} regionId={sources[0].regionId} spot={spot} /> : (
          <>
            <Hint id="merge.pick">从两边各挑几条想带走的。没挑的不会带进新节点，原来两个节点都留着。</Hint>
            {!loading && turns.some((source) => source.turns > 1) && <fieldset className="merge-range">
              <legend>提炼范围</legend>
              {sides.map(({ node, scope }) => scope && (
                <label key={node.id}>
                  <span title={node.title}>{node.title}</span>最近
                  <input type="number" inputMode="numeric" min={1} max={scope.turns} step={1}
                    aria-label={`「${node.title}」提炼最近轮数`} value={counts[node.id] ?? String(scope.turnsRead)}
                    onChange={(event) => setCounts({ ...counts, [node.id]: event.target.value })} />
                  / {scope.turns} 轮
                </label>
              ))}
              {invalid && <span role="alert" className="error-text">请选择 1 轮到总轮数之间的整数</span>}
            </fieldset>}
            {!loading && !disconnected && options.length > 0 && (
              <div className="merge-ask">
                <button className="text-button branch-button" disabled={!recipient?.ready || invalid} onClick={() => onLoad(limits)}>请模型提炼要点</button>
                {distilled && <button className="text-button" onClick={() => onLoad()}>改用本地摘录</button>}
                {!onPhone && <span className="muted">{recipient?.offline ? '离线演示只给示例。' : '发送标题与范围内的对话，调用一次。'}</span>}
              </div>
            )}
            {error && (
              <div className="inline-error" role="alert"><span>{error}</span><button onClick={() => onLoad()}>重新读取</button></div>
            )}
            {loading ? <Thinking late={loading === 'local'} label={loading === 'model' ? '正在请模型提炼要点…' : '正在读取两段对话…'} /> : sides.map(({ node, own, scope }) => (
              <fieldset className="merge-side" key={node.id}>
                <legend>来自「{node.title}」{distilled && scope && <small> · 已读最近 {scope.turnsRead} / {scope.turns} 轮</small>}</legend>
                {own.map((option) => (
                  <div className="merge-option" key={option.id}>
                    <label>
                      <input type="checkbox" checked={picked.includes(option.id)} onChange={() => onPick(option.id)} />
                      <span>{KINDS[option.kind] && <em>{KINDS[option.kind]}</em>}{option.text}</span>
                    </label>
                    <div className="merge-quotes">
                      {option.quotes.filter(quote => quote.nodeId === node.id && quote.revision).map((quote, i) => <button className="text-button" key={i}
                        onClick={() => switchTab(ids.indexOf(node.id), quote)}>看第 {quote.seq} 条</button>)}
                    </div>
                  </div>
                ))}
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
        <p className="muted" aria-live="polite">
          {!onPhone && recipient && !disconnected && <span className="merge-recipient">
            模板「{recipient.profileName}」 · {recipient.label}{recipient.remote && ' · 会外发，可能收费'}
          </span>}
          {disconnected || (recipient && !recipient.ready) ? '请先设置可用的结构化模型。' : missing.length
          ? `还要从${missing.map(({ node }) => `「${node.title}」`).join('和')}里挑至少一条。`
          : onPhone ? '来源将变为只读，消解后可继续。'
          : `${recipient?.offline ? '本机演示使用' : '调用一次，发送'}标题、所选 ${picked.length} 条和填写的问题。来源会变为只读，消解后可继续。`}</p>
        <button className="button secondary" onClick={onClose}>取消</button>
        <button className="button primary" disabled={disconnected || !recipient?.ready || Boolean(loading) || missing.length > 0} onClick={onGenerate}>生成融合节点</button>
      </div>
    </Modal>
  );
}
