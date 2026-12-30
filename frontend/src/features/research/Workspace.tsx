import { Rail } from '../../shared/Rail';
import { useEffect, useState } from 'react';
import { ApiError, errorText } from '../../shared/api/core';
import { inMacPreview, onPhone } from '../../shared/shell';
import { readDirectory, type Commit, type Directory, type Stream } from '../../shared/api/research';
import { Connections } from './Connections';
import { Importer } from './Importer';
import { ResearchReader } from './ResearchReader';
import './research.css';

export type View = 'timeline' | 'lookup' | 'receipts' | 'connections';
export interface Lock {
  writing: boolean;
  lock: (active: boolean) => void;
}
const pages: [View, string][] = [
  ['timeline', '变化记录'], ['lookup', '查找背景'], ['receipts', '接入凭据'],
];
if (!onPhone) pages.push(['connections', '连接权限']);

function StreamPicker({ streams, current, locked, choose }: {
  streams: Stream[]; current: Stream; locked: boolean; choose: (id: string) => void;
}) {
  if (streams.length === 1) return <strong className="rs-single"><bdi>{current.title}</bdi></strong>;
  const counts = new Map<string, number>();
  for (const stream of streams) counts.set(stream.title, (counts.get(stream.title) ?? 0) + 1);
  const repeated = (entry: Stream) => counts.get(entry.title)! > 1;
  if (streams.length > 3) return <select aria-label="选择研究脉络" value={current.id} disabled={locked}
    onChange={event => choose(event.target.value)}>
    {streams.map(s => <option value={s.id} key={s.id}>{s.title}{repeated(s) ? ' · ' + s.id : ''}</option>)}
  </select>;
  return <div className="rs-streams" role="group" aria-label="选择研究脉络">
    {streams.map(s => <button type="button" key={s.id} disabled={locked} aria-pressed={s.id === current.id}
      title={repeated(s) ? s.title + ' · ' + s.id : s.title} onClick={() => choose(s.id)}>
      <bdi>{s.title}</bdi>
      <span>{repeated(s) && s.id.slice(-6) + ' · '}{s.count} 条</span>
    </button>)}
  </div>;
}

export default function Workspace({ writing, lock }: Lock) {
  const [directory, setDirectory] = useState<Directory>();
  const [selected, select] = useState('');
  const [view, change] = useState<View>('timeline');
  const [loading, pending] = useState(true);
  const [revision, refresh] = useState(0);
  const [issue, report] = useState('');
  const [warning, warn] = useState(false);
  const [receipt, applied] = useState<Commit>();
  const [importing, setImporting] = useState(false);
  const reload = () => { pending(true); refresh(number => number + 1); };
  useEffect(() => {
    const stop = new AbortController();
    pending(true);
    report('');
    readDirectory(stop.signal).then(result => {
      if (stop.signal.aborted) return;
      if (!Array.isArray(result?.streams) || !Array.isArray(result.connections)) throw new Error('资料清单不完整，请重新读取。');
      setDirectory(result);
      select(id => id && result.streams.some(item => item.id === id) ? id : result.streams[0]?.id ?? '');
    }).catch(error => {
      if (stop.signal.aborted) return;
      setDirectory(undefined);
      report(error instanceof ApiError && error.status === 404 ?
        '请在 Mac 或 Android 版 MindNova 中打开「外部资料」，接入助手整理的 MTL 文件。' :
        errorText(error, '无法读取本机研究资料。'));
    }).finally(() => { if (!stop.signal.aborted) pending(false); });
    return () => stop.abort();
  }, [revision]);
  const item = directory?.streams.find(stream => stream.id === selected);
  const readOnly = Boolean(directory?.readOnly || item?.readOnly);
  const locked = writing || loading;
  const arrived = (result: Commit) => {
    window.dispatchEvent(new Event('mindnova:research-change'));
    applied(result);
    setImporting(false);
    select(result.id);
    change('timeline');
    reload();
  };
  const removed = (syncWarning = false) => {
    warn(syncWarning);
    window.dispatchEvent(new Event('mindnova:research-change'));
    setDirectory(undefined);
    select('');
    change('timeline');
    applied(undefined);
    reload();
  };
  return <div className="research-workspace" data-compact={(!item || importing) || undefined}>
    <header className="rs-top">
      <p className="rs-caption">本机私有 · 外部讨论摘要与原话短摘</p>
      {!importing && <button className="text-button" disabled={locked} onClick={reload}>刷新</button>}
    </header>
    {issue && <p className="inline-error" role="alert">{issue}</p>}
    {warning && <div className="warning-banner rs-row" role="status">
      <span>已撤回研究和连接。本机待办的清理尚未确认，请核对原会话的同步状态。</span>
      <button className="text-button" onClick={() => warn(false)}>收起</button>
    </div>}
    {receipt && <div className="notice-banner rs-row" role="status">
      <span>{receipt.replayed ? '已取回原回执' : '已接入'} · 新增 {receipt.accepted} · 跳过 {receipt.skipped} · 共 {receipt.total} 条</span>
      <button className="text-button" onClick={() => applied(undefined)} aria-label="收起接入结果">收起</button>
    </div>}
    {loading && !directory && <p className="panel-state">正在核对本机资料…</p>}
    {directory && !importing && <>
      <div className="rs-row rs-choose">
        {item && <StreamPicker streams={directory.streams} current={item} locked={locked} choose={id => {
          if (id === item.id) return;
          select(id);
          applied(undefined);
          change('timeline');
        }} />}
        {!directory.readOnly && <button type="button" className={'button ' + (item ? 'secondary' : 'primary')}
          disabled={locked} onClick={() => { applied(undefined); setImporting(true); }}>接入文件</button>}
      </div>
      {readOnly && <p className="rs-caption">当前仅允许查看。</p>}
      {!item && !loading && <div className="empty-panel rs-start">
        <strong>把已有讨论带到这里</strong>
        <p>导入由助手整理的私有 MTL 0.1 文件，查看想法如何被提出、修正与采纳。</p>
        <p>原来的区域与对话保持不变。预览和查找都在本机完成。</p>
      </div>}
      {item && <>
        <Rail role="navigation" className="rs-nav" aria-label="研究脉络视图">
          {pages.map(([key, name]) => <button type="button" key={key} disabled={locked}
            aria-pressed={view === key} onClick={() => change(key)}>{name}</button>)}
        </Rail>
        {view === 'connections' ?
          <Connections key={item.id} item={item} online={directory.online === true && !inMacPreview()} connections={directory.connections.filter(row => row.stream === item.id)}
            reload={reload} readOnly={readOnly} writing={locked} lock={lock} /> :
          !loading && <ResearchReader key={item.id + '/' + revision} item={item} view={view} change={change}
            readOnly={readOnly} writing={writing} lock={lock} removed={removed} onSeek={() => applied(undefined)} />}
      </>}
    </>}
    {directory && importing && !directory.readOnly &&
      <Importer streams={directory.streams.filter(s => !s.readOnly)} selected={readOnly ? '' : selected}
        cancel={() => setImporting(false)} arrived={arrived} writing={writing} lock={lock} />}
  </div>;
}
