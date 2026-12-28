import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Hint } from '../../shared/Hint';
import { useFlip } from '../../shared/useFlip';
import { rowMotion, usePresence } from '../../shared/usePresence';
import { Thinking } from '../../shared/Thinking';
import { ApiError, deleteKnowledge, errorText, extractKnowledge, getKnowledge } from '../../shared/api';
import type { ConversationNode, KnowledgeCard } from '../../shared/types';
import { Disclosure, useAnalysisAction } from './AnalysisAccess';
import type { Unit } from '../../shared/api/insightReader';
import { reviewProposal, reviseCard } from '../../shared/api/cards';
import { CardReview } from './CardReview';
import { UnitDetails } from './UnitDetails';
import { KnowledgeChanges } from './KnowledgeChanges';
import { useKnowledgeReader } from './useKnowledgeReader';
import { CardRow } from './CardRow';
import '../../styles/knowledge.css';
import '../../styles/knowledge-changes.css';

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
  // 文本留在输入框内，只有能否检索发生变化时才需要刷新卡片区。
  const query = useRef<HTMLInputElement>(null);
  const [searchable, allowSearch] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [applied, setApplied] = useState('');
  const latest = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const access = useAnalysisAction('knowledge');
  const description = useId();
  const node = nodes[nodeId];
  const study = useKnowledgeReader(node);
  const reader = { ...study, navigate: onNavigate, readOnly: !!node?.lockedBy, busy: busy || study.busy };

  // 每个单元只挂到对应版本的原卡。近期材料沿用这张卡的编辑、出处和关联操作。
  const { byCard, recent, ordered } = useMemo(() => {
    const byCard = new Map<string, Unit[]>();
    const current = new Map(cards.map(card => [card.id, card]));
    const recent = new Set<KnowledgeCard>();
    for (const unit of reader.units) {
      const card = current.get(unit.cardIds[0]);
      if (!card || card.version !== unit.version || card.nodeId !== unit.nodeId) continue;
      if (!applied && card.nodeId === nodeId && recent.size < 2) recent.add(card);
      const items = byCard.get(card.id) ?? [];
      items.push(unit);
      byCard.set(card.id, items);
    }
    return { byCard, recent, ordered: recent.size ? [...recent, ...cards.filter(c => !recent.has(c))] : cards };
  }, [cards, nodeId, applied, reader.units]);
  const shown = usePresence(ordered, idOf);
  useFlip(list, shown);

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
    (text: string) => run(async () => {
      const result = await getKnowledge(nodeId, text);
      setApplied(text.trim());
      return result;
    }, '知识卡加载失败'),
    [nodeId, run],
  );

  useEffect(() => { void search(''); }, [search]);

  // 所有维护都使用本机接口。写入后按原检索条件刷新，失败只读回实况，绝不重发写入。
  async function mutate(work: () => Promise<unknown>, done: string) {
    if (busy) return false;
    let committed = false;
    await run(async () => {
      try {
        await work();
        committed = true;
      } catch (cause) {
        const actual = await getKnowledge(nodeId, applied).catch(() => null);
        if (actual) setCards(actual);
        throw cause;
      }
      onChanged();
      window.dispatchEvent(new Event('mindnova:selection'));
      setNotice(done);
      return getKnowledge(nodeId, applied);
    }, '未能确认结果，请刷新知识卡');
    reader.reload();
    return committed;
  }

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
      const result = applied ? await getKnowledge(nodeId, applied) : after;
      setNotice(added > 0 ? `新增 ${added} 条知识` : '没有新的知识，已有的不会重复');
      return result;
    }, '知识提取失败').finally(task.finish);
    reader.reload();
  }

  return (
    <section className="analysis-section">
      <div className="section-heading">
        <span>知识卡　<span className="count-badge">{cards.length}</span></span>
        <button className="text-button" disabled={busy} aria-label="刷新知识卡"
          onClick={() => { reader.reload(); void search(applied); }}>刷新</button>
      </div>
      <Hint id="knowledge.what" className="panel-description">只显示当前分支看得到的知识。提问时，相关的卡片会自动带给模型。</Hint>
      <form className="knowledge-search" onSubmit={(event) => {
        event.preventDefault();
        const value = query.current?.value.trim();
        if (!busy && value) void search(value);
      }}>
        <div>
          <input ref={query} aria-label="知识关键词" disabled={access.running}
            onChange={event => allowSearch(!!event.target.value.trim())} placeholder="输入问题，找相关的知识" />
          {(searchable || applied) && <button className="text-button" type="button" disabled={busy} onClick={() => {
            if (query.current) query.current.value = '';
            allowSearch(false);
            query.current?.focus();
            if (applied) void search('');
          }}>全部</button>}
        </div>
        <button className="button secondary" type="submit" disabled={busy || !searchable}>检索</button>
      </form>
      {(sourceMessageId || access.running) && <Disclosure id={description} target={access.target} />}
      {access.running ? (
        <button className="button secondary full-width" disabled={access.stopping}
          onClick={access.stop}>{access.stopping ? '正在确认结果…' : '停止提取'}</button>
      ) : sourceMessageId && (
        <button className="button secondary full-width" disabled={busy || !access.target}
          aria-describedby={access.target?.note ? description : undefined} onClick={() => void extract()}>从所选回答提取 / 刷新</button>
      )}
      <KnowledgeChanges reader={reader} title={node?.title ?? ''} filtered={!!applied} />
      {notice && <p className="muted" role="status">{notice}</p>}
      {busy && !cards.length && <Thinking late label="正在处理…" />}
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      <CardReview nodeId={nodeId} reader={reader} rounds={nodes[nodeId]?.rounds ?? 0} cards={cards} filtered={!!applied} busy={busy}
        onSource={id => onNavigate(nodeId, id)}
        onReview={(id, accept) => mutate(() => reviewProposal(nodeId, id, accept),
          accept ? '已收录新卡片，保留原始出处' : '已忽略这条候选')} />
      {!busy && !cards.length && (!!applied || !reader.units.length) && (
        <div className="empty-panel">
          {applied ? '当前分支没有匹配的知识卡。' : (
            <>还没有知识卡。<Hint id="knowledge.from" inline>点一条完整回答下面的「知识卡」，就能从那里提取。</Hint></>
          )}
        </div>
      )}
      {recent.size > 0 && <div className="unit-label card-recent">最近的材料 · {recent.size}</div>}
      <div className="knowledge-list" ref={list} aria-busy={busy}>
        {shown.map(({ item: card, leaving, enterBy }) => (
          <article className={`knowledge-card ${rowMotion(leaving, enterBy)}`} key={card.id}
            data-flip={card.id} data-recent={recent.has(card) || undefined} aria-hidden={leaving || undefined}>
            <CardRow card={card} own={card.nodeId === nodeId} busy={busy || leaving}
              source={nodes[card.nodeId]?.title ?? '原回答'}
              onSource={() => onNavigate(card.nodeId, card.sourceMessageId)}
              onWrite={change => {
                if (card.nodeId !== nodeId || leaving) return Promise.resolve(false);
                if (change === 'delete') return mutate(() => deleteKnowledge(nodeId, card.id, card.version), '已删除知识卡');
                const message = 'locked' in change ? (change.locked ? '已锁定，解锁后才能编辑或删除' : '已解锁') :
                  'restore' in change ? '已恢复正文，原有版本保留' : '新版已保存';
                return mutate(() => reviseCard(nodeId, card.id, card.version, change), message);
              }} />
            {!leaving && byCard.get(card.id)?.map(unit =>
              <UnitDetails key={unit.id + '/' + unit.version} unit={unit} parts={unit.id !== card.id} reader={reader} />)}
          </article>
        ))}
      </div>
    </section>
  );
}
