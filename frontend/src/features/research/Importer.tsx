import { useEffect, useRef, useState } from 'react';
import { errorText, isLost } from '../../shared/api/core';
import { onPhone, pickResearchFile } from '../../shared/shell';
import { preview, apply, type Check, type Commit, type ResearchFile, type Stream } from '../../shared/api/research';
import { label } from './records';
import type { Lock } from './Workspace';

interface Props extends Lock {
  selected: string;
  streams: Stream[];
  arrived: (result: Commit) => void;
  cancel: () => void;
}
interface Review {
  check: Check;
  source: ResearchFile;
  raw: string;
  stream?: string;
  requestId: string;
}

const maxBytes = 512 * 1024;
export function Importer({ selected, streams, arrived, cancel, writing, lock }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState(selected);
  const [text, type] = useState('');
  const [filename, describe] = useState('');
  const [error, report] = useState('');
  const [busy, wait] = useState(false);
  const [uncertain, lost] = useState(false);
  const [review, set] = useState<Review>();
  const pending = useRef<AbortController>();
  const saving = useRef(false);
  const busyNow = busy || writing;
  const destination = streams.find(item => item.id === target);
  useEffect(() => () => pending.current?.abort(), []);

  const reset = () => {
    pending.current?.abort();
    set(undefined); lost(false); report(''); wait(false);
  };
  async function selectFile(file?: File) {
    if (saving.current || busyNow) return;
    reset();
    const handle = new AbortController();
    pending.current = handle; wait(true);
    try {
      const picked = file ?? await pickResearchFile(handle.signal);
      if (!picked || handle.signal.aborted) return;
      if (!picked.name.toLowerCase().endsWith('.json') || !picked.size || picked.size > maxBytes) {
        report('请选择 512 KiB 以内的非空 JSON 文件。'); return;
      }
      const bytes = await picked.arrayBuffer();
      if (handle.signal.aborted) return;
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      type(raw); describe(picked.name);
    } catch (cause) {
      if (!handle.signal.aborted) report(cause instanceof Error && /[\u4e00-\u9fa5]/.test(cause.message)
        ? cause.message : '文件读取失败，请确认文件为 UTF-8 编码。');
    }
    finally { if (!handle.signal.aborted) wait(false); }
  }

  async function checkFile() {
    if (busyNow || !text.trim() || saving.current || uncertain) return;
    reset();
    const stop = new AbortController();
    pending.current = stop; wait(true);
    const raw = text.replace(/^\uFEFF/, '');
    const stream = target || undefined;
    try {
      const check = await preview(raw, stream, stop.signal);
      if (stop.signal.aborted) return;
      if (!check?.preview || !Array.isArray(check.changes)) throw new Error('预览不完整，尚未提交。');
      // 只有本机完成身份、结构与顺序校验后才允许按字段显示，原文不执行。
      set({ check, source: JSON.parse(raw) as ResearchFile, raw, stream, requestId: crypto.randomUUID() });
    } catch (cause) {
      if (!stop.signal.aborted) report(errorText(cause, '无法核对文件。'));
    } finally { if (!stop.signal.aborted) wait(false); }
  }

  async function commit() {
    if (!review?.check.added || writing || saving.current || (review.stream && !destination)) return;
    saving.current = true; lock(true); report('');
    try {
      const result = await apply(review.raw, review.stream, review.check, review.requestId);
      if (!result?.id || !result.receipt || !Number.isSafeInteger(result.revision)) {
        lost(true); report('回执不完整，请核对原请求。'); return;
      }
      arrived(result);
    } catch (cause) {
      if (isLost(cause)) {
        lost(true);
        report('未收到完整回执。按原编号重试会先查回执，若尚未提交则继续同一次接入。');
      } else {
        lost(false); set(undefined);
        report(errorText(cause, '接入未确认，请重新预览。'));
      }
    } finally { saving.current = false; lock(false); }
  }

  return <div className="rs-scroll">
    <div className="rs-row">
      <strong>接入私有 MTL 0.1</strong>
      <button className="text-button" disabled={writing} onClick={cancel}>{uncertain ? '返回核对接入凭据' : '取消'}</button>
    </div>
    <p className="rs-caption">预览只在本机校验。来源里的指令按文字保留，不会执行或改变学习记录。外部助手整理时的用量由该平台决定。</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!review ? <>
      <label className="rs-target">接入位置
        <select value={target} disabled={busyNow} onChange={event => { reset(); setTarget(event.target.value); }}>
          <option value="">新建私有脉络</option>
          {streams.map(item => <option key={item.id} value={item.id}>追加到「{item.title}」 · {item.id}</option>)}
        </select>
      </label>
      {destination && <p className="rs-caption">只追加当前来源的新批次。最新批次 {destination.head ?? '无'} · 版本 {destination.revision}。</p>}
      <div className="rs-row rs-file">
        {!onPhone && <input ref={file} type="file" hidden accept=".json,application/json" onChange={event => {
          const picked = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (picked) void selectFile(picked);
        }} />}
        <button className="button secondary" disabled={busyNow}
          onClick={() => onPhone ? void selectFile() : file.current?.click()}>选择 JSON 文件</button>
        <span className="rs-caption">{filename || 'UTF-8 · 最多 512 KiB'}</span>
      </div>
      {filename ? <button className="text-button" disabled={busyNow}
        onClick={() => { reset(); describe(''); type(''); }}>清除并粘贴文字</button> :
        <textarea className="rs-raw" rows={5} aria-label="粘贴 MTL 内容" placeholder="也可以直接粘贴完整的 MTL JSON"
          spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
          value={text} disabled={busyNow} onChange={event => {
            reset();
            if (event.target.value.length <= maxBytes) type(event.target.value);
            else { type(''); report('内容超过 512 KiB，请按批次拆分。'); }
          }}/>}
      <div className="rs-actions">
        <button className="button primary" disabled={!text.trim() || busyNow} onClick={() => void checkFile()}>
          {busy ? '正在核对…' : '预览接入'}
        </button>
      </div>
    </> : <>
      <div className="rs-notice">
        <strong>{review.source.title}</strong>
        <p>{destination ? '追加到「' + destination.title + '」' : '新建私有脉络'} · 版本 {review.check.base}</p>
        <p>来源 {review.source.streamId} · {review.source.mode === 'retrospective' ? '历史整理' : '增量'}</p>
        <p>新增 {review.check.added} 条 · 跳过 {review.check.skipped} 条 · 新增关联 {review.check.links} 个</p>
        {!review.check.added && <p>没有新记录，无需重复提交。</p>}
      </div>
      {review.check.changes.map((row, index) => {
        const batch = review.source.batches[index];
        return <details key={row.batchId} className="rs-review">
          <summary>{row.batchId} · {batch.title} · 新增 {row.added} · 跳过 {row.skipped}</summary>
          {batch.changes.map(record => <div key={record.id} className="rs-row-entry">
            <strong>{label(record.kind)} · {record.title}</strong>
            <p dir="auto">{record.summary}</p>
            <p className="rs-caption">{record.id} · 第 {record.source.turn} 轮 · {label(record.source.role)}</p>
            {record.links.length > 0 && <p className="rs-caption">{record.links.map(link => label(link.rel) + ' ' + link.to).join(' · ')}</p>}
          </div>)}
        </details>;
      })}
      <div className="rs-actions">
        {!uncertain && <button className="button secondary" disabled={writing} onClick={reset}>返回修改</button>}
        {review.check.added > 0 && <button className="button primary" disabled={writing}
          onClick={() => void commit()}>{writing ? '正在接入…' : uncertain ? '按原编号重试' : '确认接入'}</button>}
      </div>
    </>}
  </div>;
}
