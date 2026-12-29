import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../../shared/Modal';
import { errorText } from '../../shared/api';
import { offlineFile } from '../interactive/offlineFile';
import { SharePreview } from './SharePreview';
import { labelFor, materials, publish, type Material } from './shareMaterials';
import { packet } from './sharePacket';
import type { Frame } from './frames';
import './share.css';

interface Props { regionId:string; frames:Frame[]; index:number; onClose:()=>void }
function toggle(current: Set<number>, key: number) {
  const next = new Set(current);
  if (current.has(key)) next.delete(key); else next.add(key);
  return next;
}

export function ShareJourney({ regionId, frames, index, onClose }: Props) {
  const [from,start] = useState(Math.max(0,index-29));
  const [to,end] = useState(index);
  const [personal,disclose] = useState(false);
  const [except,exclude] = useState(new Set<number>());
  const [preview,show] = useState<Material[]>();
  const [removed,remove] = useState(new Set<number>());
  const [noFigure,omitFigure] = useState(new Set<number>());
  const [noAnswer,omitAnswer] = useState(new Set<number>());
  const [error,alert] = useState('');
  const [status,update] = useState('');
  const [busy,setBusy] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const selectable = useMemo(() => {
    const positions: number[] = [];
    const answered = new Set<string>();
    for (let i=from; i<=to; i++) {
      const step = frames[i].step;
      if (step.kind === 'ask') answered.add(step.data.question);
    }
    for (let i=from; i<=to; i++) {
      const step = frames[i].step;
      if (!labelFor(step) || step.kind === 'sent' && answered.has(step.data.question)) continue;
      if (!personal && (step.kind === 'report' || step.kind === 'study' &&
        ['practice.hint','practice.case','practice.disputed'].includes(step.data.activity))) continue;
      positions.push(i);
    }
    return positions;
  },[frames,from,to,personal]);
  const selected = selectable.filter(i => !except.has(i));
  const kept = useMemo(() => preview?.filter(row => !removed.has(row.index)) ?? [],[preview,removed]);
  const chapters = useMemo(() => publish(kept,noFigure,noAnswer),[kept,noFigure,noAnswer]);
  function close() {
    request.current?.abort();
    onClose();
  }
  function back() {
    show(undefined);
    remove(new Set());
    omitFigure(new Set());
    omitAnswer(new Set());
    alert('');
    update('');
  }
  async function build() {
    if (request.current) return;
    alert('');
    update(preview ? '重新核对公开材料…' : '从本机读取所选章节…');
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const runtime = preview ? (chapters.some(c => c.figure) ? await import('virtual:mindnova-file-journey')
        : await import('virtual:mindnova-file-journey-text')) : null;
      if (controller.signal.aborted) return;
      const rows = await materials(regionId,frames,preview ? kept.map(m => m.index) : selected,personal,controller.signal);
      if (controller.signal.aborted) return;
      if (!preview || !runtime) {
        show(rows);
        update('');
        return;
      }
      const checked = publish(rows,noFigure,noAnswer);
      if (JSON.stringify(checked) !== JSON.stringify(chapters)) {
        back();
        alert('有材料已变化或被撤回，请重新预览。');
        return;
      }
      offlineFile('离线跟学', 'journey', packet(checked), runtime.default);
      update('已请求保存。保留生成的 HTML 即可在浏览器离线打开。');
    } catch (cause) {
      if (!controller.signal.aborted) {
        update('');
        alert(errorText(cause,'本机材料无法读取，请重新选择或缩小范围。'));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = undefined;
    }
  }
  const options = useMemo(() => frames.map((f,i) => <option key={f.step.seq} value={i}>
    {i+1} · {f.headline.slice(0,45)}
  </option>),[frames]);

  return <Modal title={preview ? '核对公开材料' : '导出离线跟学'} wide onClose={close}>
    <section className="share-panel" key={preview ? 'review' : 'select'} aria-busy={busy}>
      {!preview ? <>
        <p>仅在本机生成一个 HTML 文件，可观看、先答再看、试调图解，或从任一步另存分支。不会上传或调用模型。</p>
        <div className="share-range">
          <label>起点
            <select value={from} disabled={busy} onChange={e => {
              const n = Number(e.currentTarget.value); start(n); if (n > to) end(n);
            }}>{options}</select>
          </label>
          <label>终点
            <select value={to} disabled={busy} onChange={e => {
              const n = Number(e.currentTarget.value); end(n); if (n < from) start(n);
            }}>{options}</select>
          </label>
          <button className="text-button" disabled={busy} onClick={() => { start(0); end(index); }}>到当前</button>
          <button className="text-button" disabled={busy} onClick={() => { start(0); end(frames.length-1); }}>全程</button>
        </div>
        <label className="share-option">
          <input type="checkbox" checked={personal} disabled={busy} onChange={e => disclose(e.currentTarget.checked)} />
          <span>允许展示我的选择、错因、提示路径及引用作答的材料</span>
        </label>
        <p className="muted">仅列出可分享的学习步骤。同一问答合并呈现，不包含布局调整、隐藏上下文或未选章节的原文。</p>
        <div className="share-actions">
          <strong>已选 {selected.length} / {selectable.length}</strong>
          <button className="text-button" disabled={busy} onClick={() => exclude(new Set())}>全选</button>
          <button className="text-button" disabled={busy} onClick={() => exclude(new Set(selectable))}>清空</button>
        </div>
        <div className="share-list">
          {selectable.map(i => <label className="share-option" key={i}>
            <input type="checkbox" checked={!except.has(i)} disabled={busy} onChange={() => exclude(toggle(except,i))} />
            <span>{i+1} · {frames[i].headline}</span>
          </label>)}
          {!selectable.length && <p className="muted">该范围内没有可公开的学习章节。请调整起止位置。</p>}
        </div>
      </> : <>
        <p>将保存 {chapters.length} 章。{personal ? '包含所选个人记录。' : '未附带作者选项和错因。'}
          已清理常见凭据、链接与代码，请再检查正文中的姓名、隐私和间接引用。</p>
        <div className="share-list preview">
          {chapters.map((c,i) => {
            const key = kept[i].index;
            return <SharePreview chapter={c} number={i+1} key={key} busy={busy}
              drop={() => remove(toggle(removed,key))}
              hasFigure={!!kept[i].chapter.figure}
              showFigure={!noFigure.has(key)} toggleFigure={() => omitFigure(toggle(noFigure,key))}
              hasAnswer={!!kept[i].chapter.result && c.kind === 'question'}
              showAnswer={!noAnswer.has(key)} toggleAnswer={() => omitAnswer(toggle(noAnswer,key))} />;
          })}
          {!chapters.length && <p className="muted">已移除全部章节。</p>}
        </div>
        <p className="muted">答案仅在页面上隐藏，查看文件源码仍能看到。文件另存后无法远程收回。个人进度与作者记录相互独立。单文件上限 1 MiB。</p>
      </>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {status && <p role="status" className="muted">{status}</p>}
      <footer className="share-actions">
        {preview && <>
          <button className="text-button" disabled={busy} onClick={back}>重新选择</button>
          {!!removed.size && <button className="text-button" disabled={busy} onClick={() => remove(new Set())}>
            恢复移除的 {removed.size} 章
          </button>}
        </>}
        <button className="button primary" disabled={busy || !(preview ? chapters : selected).length}
          onClick={() => void build()}>{preview ? '保存离线文件' : '预览公开材料'}</button>
      </footer>
    </section>
  </Modal>;
}
