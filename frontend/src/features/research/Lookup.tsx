import { useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/api/core';
import { resolve, type Selection } from '../../shared/api/research';
import { label, stamp } from './records';

interface Props {
  stream: string;
  at?: string;
  turn?: number;
  topic: string;
  intent: string;
  write: (text: string) => void;
  visit: (id: string) => void;
}
interface Omission { id: string; title: string; source: boolean }
function inRange(value: string, min: number, max: number) {
  return Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
}

/** 只展示后端返回的这一份投影，不从完整时间线补齐已排除的关系或判断。 */
export function Lookup({ stream, at, turn, topic, intent, write, visit }: Props) {
  const [budget, adjust] = useState('1600');
  const [limit, count] = useState('6');
  const [omitted, exclude] = useState<Omission[]>([]);
  const [result, show] = useState<Selection>();
  const [error, report] = useState('');
  const [busy, wait] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const clear = () => {
    request.current?.abort(); wait(false); show(undefined); report('');
  };
  const valid = !!at && !!intent.trim() && inRange(budget,64,6000) && inRange(limit,1,12);
  const lookup = async (except = omitted) => {
    if (!valid) return;
    clear();
    const controller = new AbortController();
    request.current = controller;
    wait(true); exclude(except);
    const list = (source: boolean) => {
      const ids = except.filter(x => x.source === source).map(x => x.id);
      return ids.length ? ids : undefined;
    };
    try {
      const reading = await resolve(stream, {
        intent: intent.trim(), at, throughTurn: turn, topic: topic || undefined,
        budget: Number(budget), limit: Number(limit), exclude: list(false), omitSources: list(true),
      }, controller.signal);
      if (!controller.signal.aborted) show(reading);
    } catch (cause) {
      if (!controller.signal.aborted) report(errorText(cause, '无法核对这个范围的背景。'));
    } finally { if (!controller.signal.aborted) wait(false); }
  };

  return <div className="rs-scroll">
    <p className="rs-caption">本机查找 · 仅展示给你 · 不发给助手或模型</p>
    <form className="rs-query" onSubmit={event => { event.preventDefault(); if (!busy) void lookup(); }}>
      <textarea rows={2} maxLength={1024} aria-label="想继续的问题" placeholder="想继续研究什么？例如，上次讨论定到哪一步了？"
        value={intent} spellCheck={false} autoComplete="off" onChange={event => { clear(); write(event.target.value); }} />
      <div className="rs-row">
        <label>估算 token 上限
          <input type="number" value={budget} min="64" max="6000" required onChange={event => { clear(); adjust(event.target.value); }} />
        </label>
        <label>最多条数
          <input type="number" value={limit} min="1" max="12" required onChange={event => { clear(); count(event.target.value); }} />
        </label>
        <button type="submit" className="button primary" disabled={!valid || busy}>{busy ? '查找中…' : '查找背景'}</button>
      </div>
      {!inRange(budget,64,6000) || !inRange(limit,1,12) ?
        <p className="error-text">上限为 64–6,000 个 token，最多 1–12 条。请使用整数。</p> : null}
    </form>
    {omitted.length > 0 && <div className="rs-notice">
      <strong>本次排除</strong>
      {omitted.map(item => <div className="rs-row" key={item.id}>
        <span>{item.source ? '同轮发言和依赖记录' : '仅此条'} · {item.title}</span>
        <button className="text-button" disabled={busy} onClick={() => {
          const next = omitted.filter(row => row.id !== item.id);
          if (valid) void lookup(next); else exclude(next);
        }}>恢复</button>
      </div>)}
    </div>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {result && <>
      <p role="status" className="notice-banner">
        {result.items.length ? '选入 ' + result.items.length + ' 条' : '没有符合条件的材料'}
        {' · 约 ' + result.estimatedTokens + ' / ' + result.budget + ' token'}
        {result.clipped && ' · 有整条省略'}
      </p>
      {result.notes.map((note, index) => <p className="rs-caption" key={index}>{note}</p>)}
      {result.items.map(row => <article className="rs-row-entry" key={row.id}>
        <div className="rs-meta">
          <span className="rs-tag">{label(row.kind)}</span>
          <span>{label(row.source.role)} · 第 {row.source.turn} 轮 · {stamp(row.source.turnStartedAt)}</span>
          {row.status && row.status !== row.kind && <span className="rs-note">{label(row.status)}</span>}
        </div>
        <h3>{row.title}</h3>
        <p className="rs-copy" dir="auto">{row.summary}</p>
        {row.links.map(link => {
          const related = result.items.find(r => r.id === link.to);
          return related && <p key={link.rel + link.to} className="rs-caption">{label(link.rel)} · {related.title}</p>;
        })}
        <div className="rs-actions">
          <button type="button" className="small-button" onClick={() => visit(row.id)}>回到变化记录 ↗</button>
          {[false,true].map(source => <button type="button" key={String(source)} className="text-button"
            disabled={omitted.length >= 256 || busy} onClick={() => void lookup([...omitted, { id: row.id, title: row.title, source }])}>
            {source ? '排除这次发言及依赖' : '排除此条'}
          </button>)}
        </div>
      </article>)}
    </>}
  </div>;
}
