import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, searchMessages, type MessageHit } from '../../shared/api';
import type { ConversationNode } from '../../shared/types';
import { readTarget, unavailable, type SearchTarget } from './searchTarget';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard';
import { Modal } from '../../shared/Modal';
import { onPhone } from '../../shared/shell';
import { useRead } from '../../shared/useRead';

type Props = {
  scope: {all:boolean};
  current?: ConversationNode;
  search: (all:boolean) => void;
  close: () => void;
  choose: (item:SearchTarget) => void;
};
const PAGE = 24;

export function MessageSearch({ scope, current, search, close, choose }: Props) {
  const [draft, edit] = useState('');
  const [query, commit] = useState('');
  const [offset, page] = useState(0);
  const [index, point] = useState(0);
  const [composing, compose] = useState(false);
  const [opening, setOpening] = useState('');
  const [problem, report] = useState('');
  const pending = useRef<AbortController>();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const nodeId = scope.all ? null : current?.id ?? null;
  const regionId = scope.all ? null : current?.regionId ?? null;
  const paused = composing || !query || draft.trim() !== query || (!scope.all && !current);
  const { data, error, retry } = useRead([nodeId,regionId,query,offset], signal =>
    searchMessages(query,nodeId,regionId,offset,PAGE,signal), '查找失败，请重试', paused);
  const hits = paused ? undefined : data?.items;

  useLayoutEffect(() => {
    setOpening('');
    report('');
    return () => { pending.current?.abort(); pending.current = undefined; };
  }, [scope,draft,offset,current?.id,current?.regionId]);
  const locate = async (hit:MessageHit) => {
    if (pending.current || !hits?.includes(hit)) return;
    const job = new AbortController();
    pending.current = job;
    setOpening(hit.messageId);
    report('');
    try {
      const target = await readTarget(hit,job.signal);
      if (!job.signal.aborted) choose(target);
    } catch (cause) {
      if (job.signal.aborted) return;
      report(cause instanceof ApiError && cause.status===404 ? unavailable : '暂时无法打开这条结果。');
      input.current?.focus();
    } finally {
      if (pending.current === job) {
        pending.current = undefined;
        setOpening('');
      }
    }
  };

  useEffect(() => {
    if (composing || query === draft.trim()) return;
    const timer = setTimeout(() => commit(draft.trim()), 170);
    return () => clearTimeout(timer);
  },[draft,query,composing]);
  useLayoutEffect(() => {
    page(0);
    point(0);
    input.current?.focus();
  },[scope]);
  useLayoutEffect(() => {
    if (!hits) return;
    list.current?.children[index]?.scrollIntoView({block:'nearest'});
  },[hits,index]);

  const flip = (step:number) => {
    page(offset+step*PAGE);
    point(0);
    input.current?.focus();
  };
  return <Modal title="查找对话" onClose={close}>
    <div className="message-search">
      <div className="search-scope" role="group" aria-label="查找范围">
        <button type="button" disabled={!current} aria-pressed={!scope.all} onClick={() => search(false)}>当前对话</button>
        <button type="button" aria-pressed={scope.all} onClick={() => search(true)}>全部对话</button>
      </div>
      <div className="search-field">
        <input ref={input} data-modal-focus type="text" autoComplete="off" spellCheck={false} role="combobox"
          enterKeyHint={onPhone ? 'search' : undefined}
          aria-label="查找正文" placeholder="输入说过的话…" aria-controls={id} aria-expanded={!!hits?.length}
          aria-activedescendant={hits?.[index] ? id+'-'+index : undefined} maxLength={120} value={draft}
          onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
          onChange={e => { edit(e.target.value); page(0); point(0); }}
          onKeyDown={e => {
            if (composing || isComposingKey(e.nativeEvent) || !hits?.length) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              point((index + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
            } else if (isSubmitKey(e.nativeEvent) && !e.repeat && hits[index]) {
              e.preventDefault();
              void locate(hits[index]);
            }
          }} />
        {onPhone && draft && <button className="icon-button" type="button" aria-label="清空查找内容"
          onPointerDown={event => event.preventDefault()}
          onClick={() => { compose(false); edit(''); commit(''); page(0); point(0); input.current?.focus(); }}>
          <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
            <circle cx="10" cy="10" r="8" /><path d="m7 7 6 6m-6 0 6-6" />
          </svg>
        </button>}
      </div>
      <p className="muted" role="status" data-hits={!!hits?.length && !opening && !problem && !error || undefined}>
        {!draft.trim() ? '只在本机查找已保存的对话正文。'
        : opening ? '正在定位原文…'
        : !paused && (problem || error) ? <>{problem || error} <button className="text-button"
          onClick={()=>{ report(''); point(0); retry(); input.current?.focus(); }}>重新查找</button></>
        : !hits ? '正在查找…' : !hits.length ? '没有找到这段话。'
        : onPhone ? '本页 ' + hits.length + ' 条，点按定位原文' : '↑ ↓ 选择，回车定位原文'}</p>
      <div id={id} role="listbox" aria-label="查找结果" ref={list} className="search-hits">
        {hits?.map((hit,i) => <button key={hit.messageId} id={id+'-'+i} role="option" type="button"
          tabIndex={-1} aria-selected={index===i} aria-busy={opening===hit.messageId} onClick={() => void locate(hit)}>
          <small>
            <span>{[hit.regionName ?? '灵感胶囊', hit.title === hit.regionName ? '' : hit.title].filter(Boolean).join(' · ')}</span>
            {' · '}{hit.role === 'user' ? '你' : 'MindNova'} #{hit.seq}
          </small>
          <span><span>{hit.before}</span><mark>{hit.match}</mark><span>{hit.after}</span></span>
        </button>)}
      </div>
      {hits && (offset > 0 || data?.more) && <div className="modal-actions">
        <button className="text-button" disabled={!offset} onClick={() => flip(-1)}>上一页</button>
        <span>{offset+1} – {offset+hits.length}</span>
        <button className="text-button" disabled={!data?.more} onClick={() => flip(1)}>下一页</button>
      </div>}
    </div>
  </Modal>;
}
