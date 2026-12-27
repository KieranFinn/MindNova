import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Hint } from '../../shared/Hint';
import { usePresence } from '../../shared/usePresence';
import { Thinking } from '../../shared/Thinking';
import { ApiError, deleteKnowledge, errorText, extractKnowledge, getKnowledge } from '../../shared/api';
import type { ConversationNode, KnowledgeCard } from '../../shared/types';
import { Disclosure, useAnalysisAction } from './AnalysisAccess';

const LEAVE_MS = 340;
const idOf = (card: KnowledgeCard) => card.id;

interface KnowledgeCardsProps {
  nodeId: string;
  nodes: Record<string, ConversationNode>;
  /** 从哪条回答点进来的；不属于当前节点时为空，就不提供提取按钮。 */
  sourceMessageId: string | null;
  onNavigate: (nodeId: string, messageId?: string) => void;
  onChanged: () => void;
}

/** 当前分支看得见的知识。换节点时由外面换 key，所以这里不用管旧节点的残留。 */
export function KnowledgeCards({ nodeId, nodes, sourceMessageId, onNavigate, onChanged }: KnowledgeCardsProps) {
  const [cards, setCards] = useState<KnowledgeCard[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const latest = useRef(0);
  const shown = usePresence(cards, idOf, LEAVE_MS);
  const access = useAnalysisAction('knowledge');
  const description = useId();

  const run = useCallback(async (work: () => Promise<KnowledgeCard[]>, fallback: string) => {
    const current = ++latest.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await work();
      if (current === latest.current) setCards(result);
    } catch (cause) {
      if (current !== latest.current) return;
      if (cause instanceof ApiError && cause.code === 'operation_cancelled') setNotice('已停止提取知识。');
      else setError(errorText(cause, fallback));
    } finally {
      if (current === latest.current) setBusy(false);
    }
  }, []);

  const search = useCallback(
    (text: string) => run(() => getKnowledge(nodeId, text), '知识卡加载失败'),
    [nodeId, run],
  );

  useEffect(() => { void search(''); }, [search]);

  async function extract() {
    if (busy || !sourceMessageId) return;
    const task = access.begin();
    if (!task) return;
    await run(async () => {
      const before = await getKnowledge(nodeId, '', task.signal).catch((cause) => {
        if (task.signal.aborted) throw new ApiError('尚未发送。', 409, 'operation_cancelled');
        throw cause;
      });
      const after = await extractKnowledge(nodeId, sourceMessageId, task);
      task.finish();
      const added = after.length - before.length;
      if (added) onChanged();
      const result = query.trim() ? await getKnowledge(nodeId, query) : after;
      setNotice(added > 0 ? `新增 ${added} 条知识` : '没有新的知识，已有的不会重复');
      return result;
    }, '知识提取失败').finally(task.finish);
  }

  return (
    <section className="analysis-section">
      <div className="section-heading"><span>知识卡</span><span className="count-badge">{cards.length}</span></div>
      <Hint id="knowledge.what" className="panel-description">只显示当前分支看得到的知识。提问时，相关的卡片会自动带给模型。</Hint>
      <form className="knowledge-search" onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void search(query);
      }}>
        <input
          aria-label="知识关键词"
          disabled={access.running}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="输入问题，找相关的知识"
        />
        <button className="button secondary" type="submit" disabled={busy || !query.trim()}>检索</button>
        {query && (
          <button className="text-button" type="button" disabled={busy} onClick={() => {
            setQuery('');
            void search('');
          }}>全部</button>
        )}
      </form>
      {(sourceMessageId || access.running) && <Disclosure id={description} target={access.target} />}
      {access.running ? (
        <button className="button secondary full-width" disabled={access.stopping}
          onClick={access.stop}>{access.stopping ? '正在确认结果…' : '停止提取'}</button>
      ) : sourceMessageId && (
        <button className="button secondary full-width" disabled={busy || !access.target}
          aria-describedby={access.target?.note ? description : undefined} onClick={() => void extract()}>从所选回答提取 / 刷新</button>
      )}
      {notice && <p className="muted" role="status">{notice}</p>}
      {busy && <Thinking label="正在处理…" />}
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      {!busy && !cards.length && (
        <div className="empty-panel">
          {query ? '当前分支没有匹配的知识卡。' : (
            <>还没有知识卡。<Hint id="knowledge.from" inline>点一条完整回答下面的「知识卡」，就能从那里提取。</Hint></>
          )}
        </div>
      )}
      <div className="knowledge-list">
        {shown.map(({ item: card, leaving, entering }) => (
          <article className={`knowledge-card ${leaving ? 'leaving' : ''} ${entering ? 'entering' : ''}`} key={card.id}>
            {!!card.matchedKeywords?.length && <span className="match-keywords">匹配：{card.matchedKeywords.join(' / ')}</span>}
            <p>{card.content}</p>
            <div className="card-footer">
              <button className="citation" onClick={() => onNavigate(card.nodeId, card.sourceMessageId)}>
                来自「{nodes[card.nodeId]?.title ?? '原回答'}」↗
              </button>
              {confirming === card.id ? (
                <button className="text-button error-text" disabled={busy} onBlur={() => setConfirming(null)} autoFocus onClick={() => {
                  setConfirming(null);
                  void run(async () => {
                    await deleteKnowledge(nodeId, card.id);
                    onChanged();
                    return getKnowledge(nodeId, query);
                  }, '删除失败');
                }}>确定删除？</button>
              ) : (
                <button className="text-button" disabled={busy} onClick={() => setConfirming(card.id)}>删除</button>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
