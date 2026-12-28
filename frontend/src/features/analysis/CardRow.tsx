import { useRead } from '../../shared/useRead';
import { useState } from 'react';
import type { KnowledgeCard } from '../../shared/types';
import { cardEditions, type CardEdition, type Revision } from '../../shared/api/cards';
import { isSubmitKey } from '../../shared/keyboard';
import { Fold, LazyDetails } from '../../shared/Fold';

interface Props {
  card: KnowledgeCard;
  source: string;
  own: boolean;
  busy: boolean;
  onSource: () => void;
  onWrite: (change: Revision | 'delete') => Promise<boolean>;
}

const limit = 3000;
const names: Record<CardEdition['origin'], string> = {
  source: '从回答提取', accepted: '收录候选', edit: '手动编辑', restore: '恢复旧版', protect: '更改保护',
};
const stamp = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

/** 只标出两端相同文本之间的改动区间。按字符拆，避免在表情符号中间截断。 */
function Difference({ then, now }: { then: string; now: string }) {
  if (then === now) return <p className="muted">正文相同</p>;
  const a = Array.from(then), b = Array.from(now);
  let head = 0, tail = 0;
  const shorter = Math.min(a.length, b.length);
  while (head < shorter && a[head] === b[head]) head++;
  while (tail < shorter - head && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  const first = a.slice(0, head).join('');
  const last = a.slice(a.length - tail).join('');
  return <div className="card-difference">
    <span>旧版</span>
    <p>{first}<del>{a.slice(head, a.length - tail).join('')}</del>{last}</p>
    <span>当前</span>
    <p>{first}<ins>{b.slice(head, b.length - tail).join('')}</ins>{last}</p>
  </div>;
}

function Editions({ card, busy, onWrite }: Pick<Props, 'card' | 'busy' | 'onWrite'>) {
  const { data: rows, error, retry } = useRead([card.nodeId, card.id, card.version],
    signal => cardEditions(card.nodeId, card.id, signal), '版本记录暂时无法加载');
  if (error) return <div className="inline-error" role="alert">
    <span>{error}</span><button onClick={retry}>重试</button>
  </div>;
  if (!rows) return <p className="muted" role="status">正在读取版本…</p>;
  if (!rows.length) return <p className="muted">还没有记录过修订。</p>;
  const outdated = rows[0]?.version !== card.version;
  return <div className="card-editions">
    {outdated && <p className="warning-banner">卡片已更新，请刷新知识卡后再操作。</p>}
    {rows.map(row => {
      const current = row.version === card.version;
      const time = new Date(row.createdAt);
      const label = <>
        <strong>{current ? '当前 · ' : ''}第 {row.version} 版</strong>
        <span>{row.origin === 'protect' ? row.locked ? '锁定' : '解锁' : names[row.origin]}</span>
        {Number.isFinite(time.getTime()) && <time dateTime={row.createdAt}>{stamp.format(time)}</time>}
      </>;
      return current ? <div key={row.version} className="card-current">{label}</div> :
        <LazyDetails key={row.version} title={label}>
          <Difference then={row.content} now={card.content} />
          {row.content !== card.content && !outdated && (card.locked ?
            <p className="muted">先解锁卡片，才能恢复正文。</p> :
            <button className="small-button" disabled={busy}
              onClick={() => void onWrite({ restore: row.version })}>恢复第 {row.version} 版正文，保留后续记录</button>)}
        </LazyDetails>;
    })}
  </div>;
}

export function CardRow({ card, source, own, busy, onSource, onWrite }: Props) {
  const [mode, show] = useState<'read' | 'edit' | 'expanded'>('read');
  const [panel, select] = useState<'tools' | 'delete' | 'history'>('tools');
  const [draft, setDraft] = useState({ version: card.version, text: card.content });
  const stale = draft.version !== card.version;
  const history = mode === 'expanded' && panel === 'history';
  const tools = mode === 'expanded' && !history;
  function toggle(next: 'tools' | 'history') {
    if (next === 'history' ? history : tools) return show('read');
    select(next);
    show('expanded');
  }
  function begin(next: 'edit' | 'delete') {
    setDraft({ version: card.version, text: card.content });
    if (next === 'edit') show(next);
    else select(next);
  }
  const changed = draft.text.trim() !== card.content && !!draft.text.trim();
  const write = async (change: Revision | 'delete') => {
    if (busy || !own || (card.locked && !(typeof change === 'object' && 'locked' in change))) return false;
    const saved = await onWrite(change);
    if (saved) show('read');
    return saved;
  };
  return <>
    {!!card.matchedKeywords?.length && <span className="match-keywords">匹配：{card.matchedKeywords.join(' / ')}</span>}
    {mode === 'edit' && own ? (
      <form className="card-editor" onSubmit={event => {
        event.preventDefault();
        if (!stale && changed && !card.locked) void write({ content: draft.text.trim() });
      }}>
        <textarea aria-label="编辑知识卡正文" maxLength={limit} value={draft.text} autoFocus rows={5}
          onChange={event => setDraft({ ...draft, text: event.target.value })}
          readOnly={busy || stale || card.locked}
          onKeyDown={event => {
            if (isSubmitKey(event.nativeEvent) && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        {stale && <p className="warning-banner">原卡已更新。可先复制草稿，再取消并查看新版。</p>}
        <div className="card-tools">
          <span className="muted">{draft.text.length} / {limit}</span>
          <button className="text-button" type="button" disabled={busy} onClick={() => show('read')}>取消</button>
          <button className="button primary" type="submit" disabled={busy || stale || card.locked || !changed}>保存新版</button>
        </div>
      </form>
    ) : <p className="card-content">{card.content}</p>}
    <div className="card-footer">
      <button className="citation" title={own ? '查看来源回答' : '去来源节点管理这张卡片'} onClick={onSource}>
        来自「{source}」↗
      </button>
      {own && mode !== 'edit' && <div className="card-tools">
        <button className="text-button" title="查看版本记录" aria-expanded={history} onClick={() => toggle('history')}>
          {history ? '收起记录' : (card.locked ? '已锁定 · ' : '') + '第 ' + card.version + ' 版'}
        </button>
        <button className="text-button" aria-expanded={tools} onClick={() => toggle('tools')}>
          {tools ? '收起' : '管理'}
        </button>
      </div>}
      {!own && <small className="muted">仅来源节点可改</small>}
    </div>
    {own && <Fold open={mode === 'expanded'}>
      {panel === 'history' ? <Editions key={card.version} card={card} busy={busy} onWrite={write} /> :
        <div className="card-tools card-divider">
          {panel === 'delete' ? <>
            <span className="muted">{stale ? '卡片已更新，请先查看最新版本。' : '删除这张知识卡及其版本？'}</span>
            <button className="text-button" disabled={busy} onClick={() => show('read')}>取消</button>
            <button className="text-button error-text" disabled={busy || stale || card.locked}
              onClick={e => { if (e.detail <= 1) void write('delete'); }}>确定删除</button>
          </> : <>
            {!card.locked && <button className="text-button" disabled={busy} onClick={() => begin('edit')}>编辑</button>}
            <button className="text-button" disabled={busy} title="锁定后，需先解锁才能改写或删除"
              onClick={() => void write({ locked: !card.locked })}>{card.locked ? '解锁' : '锁定保护'}</button>
            {!card.locked && <button className="text-button" disabled={busy} onClick={() => begin('delete')}>删除</button>}
          </>}
        </div>}
    </Fold>}
  </>;
}
