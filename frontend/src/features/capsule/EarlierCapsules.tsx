import { onPhone } from '../../shared/shell';
import { useEffect, useMemo, useState } from 'react';
import { errorText, searchCapsules } from '../../shared/api';
import { RECENT_COUNT } from '../../shared/capsule';
import { Modal } from '../../shared/Modal';
import { relativeTime } from '../../shared/time';
import type { ConversationNode } from '../../shared/types';
import { useRead } from '../../shared/useRead';
import { useRovingList } from '../../shared/useRovingList';

interface Props {
  capsules: ConversationNode[];
  onRecall: (id: string) => Promise<void>;
  onDelete: (node: ConversationNode) => void;
  onClose: () => void;
}

/** 只在主动查找时请求命中短摘，旧查询未完成时不显示上一批结果。 */
export function EarlierCapsules({ capsules, onRecall, onDelete, onClose }: Props) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [opening, setOpening] = useState('');
  const [failure, setFailure] = useState('');
  const needle = text.trim();
  const list = useRovingList<HTMLUListElement>();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(needle), 160);
    return () => clearTimeout(timer);
  }, [needle]);
  const { data, error, retry } = useRead([query, capsules],
    signal => searchCapsules(query, signal), '无法查找灵感', !query || needle !== query);
  const results = useMemo(() => {
    const earlier = capsules.slice(RECENT_COUNT);
    if (!needle) return earlier.map(node => ({ node, excerpt: null }));
    if (needle !== query || !data) return;
    const hits = new Map(data.map(hit => [hit.id, hit.excerpt]));
    return earlier.filter(node => hits.has(node.id)).map(node => ({ node, excerpt: hits.get(node.id) }));
  }, [capsules, needle, query, data]);
  const pages = Math.ceil((results?.length ?? 0) / RECENT_COUNT);
  const index = Math.max(0, Math.min(page, pages - 1));
  const rows = results?.slice(index * RECENT_COUNT, (index + 1) * RECENT_COUNT);
  const recall = async (id: string) => {
    if (opening) return;
    setOpening(id);
    setFailure('');
    try {
      await onRecall(id);
      onClose();
    } catch (cause) {
      setOpening('');
      setFailure(errorText(cause, '取回失败，请重试'));
    }
  };

  return (
    <Modal title="更早的灵感" busy={!!opening} onClose={onClose}>
      <div className="earlier-capsules">
        {!onPhone && <p className="panel-description">左栏显示最近 {RECENT_COUNT} 条。取回会打开原对话，其他灵感和草稿都会保留。</p>}
        <input data-modal-focus type="search" aria-label="搜索更早的灵感" placeholder="搜索标题或对话内容"
          maxLength={120} disabled={!!opening} value={text}
          onChange={event => { setText(event.target.value); setPage(0); setFailure(''); }} />
        {error && needle === query && needle
          ? <div className="inline-error" role="alert"><span>{error}</span><button type="button" onClick={retry}>重试</button></div>
          : <p className="muted" role="status">{!results ? '正在本机查找…'
            : results.length ? `${needle ? '找到' : '共'} ${results.length} 条`
            : needle ? '没有找到相关的灵感' : '没有更早的灵感了'}</p>}
        {failure && <p className="error-text" role="alert">{failure}</p>}
        <ul key={index} ref={list} aria-label="更早的灵感清单" className="earlier-list">
          {rows?.map(({ node, excerpt }) => (
            <li key={node.id} data-roving-item>
              <button type="button" data-roving-primary className="earlier-recall" disabled={!!opening}
                aria-label={`取回并打开 ${node.title}`} onClick={() => void recall(node.id)}>
                <span>
                  <strong>{node.title}</strong>
                  <small>{node.rounds} 轮 · {relativeTime(node.lastActiveAt ?? node.createdAt)}</small>
                  {excerpt && <span className="earlier-excerpt">{excerpt}</span>}
                </span>
                <span>{opening === node.id ? '取回中…' : '取回'}</span>
              </button>
              <button type="button" className="text-button" disabled={!!opening}
                aria-label={`删除灵感胶囊 ${node.title}`} onClick={() => onDelete(node)}>删除</button>
            </li>
          ))}
        </ul>
        {pages > 1 && <div className="earlier-pages">
          <button type="button" className="text-button" disabled={!!opening || !index} onClick={() => setPage(index - 1)}>上一页</button>
          <span>{index + 1} / {pages}</span>
          <button type="button" className="text-button" disabled={!!opening || index + 1 >= pages} onClick={() => setPage(index + 1)}>下一页</button>
        </div>}
      </div>
    </Modal>
  );
}
