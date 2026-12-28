import { useRead } from '../../shared/useRead';
import { play, timing } from '../../shared/motion';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, errorText, exportDiagram, getDiagram } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import type { Diagram, DiagramLayout, Message } from '../../shared/types';
import { diagramLabels, diagramSources, diagramText, messageLabel } from './presentation';
import '../../styles/diagrams.css';

interface ReaderProps {
  diagram: Diagram;
  messages?: Message[];
  onOpen?: (nodeId: string, messageId: string, quote?: string) => void;
}

function Drawing({ spec, plan, zoom }: { spec: Diagram['spec']; plan: DiagramLayout; zoom: number }) {
  const marker = useId().replace(/:/g, '');
  const { width, height } = plan;
  return (
    <svg width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={spec.title}>
      <defs>
        <marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
          <path className="diagram-arrow" d="M0 0L7 3.5L0 7Z" />
        </marker>
      </defs>
      {plan.wires.map((wire) => (
        <g key={wire.index}>
          <path className="diagram-wire" d={wire.path}
            markerEnd={spec.type === 'relation' ? undefined : `url(#${marker})`} />
          {wire.label && <text className="diagram-edge" x={wire.x} y={wire.y + 4}>{wire.label}</text>}
        </g>
      ))}
      {plan.boxes.map((box) => (
        <g key={box.index} transform={`translate(${box.x} ${box.y})`} className={!box.index ? 'diagram-lead' : undefined}>
          <rect width={box.width} height={box.height} rx={12} />
          <text className="diagram-number" x={18} y={20}>{String(box.index + 1).padStart(2, '0')}</text>
          {box.lines.map((line, index) => (
            <text key={index} x={box.width / 2} y={43 + index * 21}>{line}</text>
          ))}
        </g>
      ))}
    </svg>
  );
}

function Comparison({ spec, zoom }: { spec: Diagram['spec']; zoom: number }) {
  return (
    <table aria-label={spec.title} style={{ fontSize: `${zoom}em` }}>
      <thead><tr>{spec.columns?.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
      <tbody>
        {spec.items.map((row) => (
          <tr key={row.id}>
            <th scope="row">{row.label}</th>
            {row.cells?.map((cell, index) => <td key={index}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SaveHTML({ id }: { id: string }) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const save = async () => {
    setWorking(true);
    setError('');
    try { await exportDiagram(id, anchor.current); }
    catch (cause) { setError(errorText(cause, '导出失败，请重试')); }
    finally { setWorking(false); }
  };
  return (
    <>
      <button className="button secondary" type="button" disabled={working} onClick={() => void save()}>
        {working ? '正在导出…' : '导出 HTML'}
      </button>
      <a hidden ref={anchor} />
      {error && <p className="error-text" role="alert">{error}</p>}
    </>
  );
}

function Sources({ diagram, messages, onOpen }: ReaderProps) {
  const [issue, setIssue] = useState('');
  const [items, setItems] = useState(() => diagramSources(diagram));
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);
  const visit = async (key: string) => {
    pending.current?.abort();
    const job = new AbortController();
    pending.current = job;
    setIssue('');
    try {
      // 打开图示后另一个窗口也可能在操作，跳转前再核对消息版本和起止位置。
      const current = await getDiagram(diagram.nodeId, diagram.id, job.signal);
      if (job.signal.aborted) return;
      const fresh = diagramSources(current);
      setItems(fresh);
      const source = fresh.find((entry) => entry.key === key);
      if (!source?.available || !source.messageId || source.start == null || source.end == null) return;
      const original = messages?.find((entry) => entry.id === source.messageId)?.content;
      const text = original && Array.from(original).slice(source.start, source.end).join('');
      onOpen?.(diagram.nodeId, source.messageId, text && text !== original?.trim() ? text : undefined);
    } catch (cause) {
      if (!job.signal.aborted) setIssue(errorText(cause, '没能核对原文'));
    }
  };
  return (
    <div className="diagram-refs">
      <span className="muted">出处</span>
      {items.map(({ key, positions, available, messageId, ...source }) => {
        if (!available || !messageId) return <span className="status-badge" key={key}>原文已失效</span>;
        const label = messageLabel(source);
        return onOpen ? (
          <button className="text-button" key={key} type="button"
            aria-label={`定位${label}，对应第 ${positions.join('、')} 项`} onClick={() => void visit(key)}>
            {label} ↗
          </button>
        ) : <span key={key}>{label}</span>;
      })}
      {issue && <p role="alert" className="error-text">{issue}</p>}
    </div>
  );
}

export function DiagramReader({ diagram, messages, onOpen }: ReaderProps) {
  const { spec, layout } = diagram;
  const [scale, setScale] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const anchor=useRef<{x:number;y:number;box:DOMRect}>();
  useLayoutEffect(() => {
    if (!layout || !viewport.current) return;
    const initial=viewport.current.clientWidth;
    if (initial>0) setFit(Math.min(1,initial/layout.width));
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width > 0) setFit(Math.min(1, width / layout.width));
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [layout]);
  const zoom = scale ?? fit;
  const lower = layout ? Math.min(fit, 0.4) : 0.8;
  const change=(delta:number)=>{
    const view=viewport.current, content=view?.firstElementChild;
    const next=delta ? Math.max(lower,Math.min(2,zoom+delta)) : null;
    if (view && content && zoom!==(next??fit)) {
      const rect=view.getBoundingClientRect(), box=content.getBoundingClientRect();
      if (box.width && box.height) anchor.current={
        box,x:(rect.left+view.clientLeft+view.clientWidth/2-box.left)/box.width,
        y:(rect.top+view.clientTop+view.clientHeight/2-box.top)/box.height,
      };
    }
    setScale(next);
  };
  useLayoutEffect(()=>{
    const view=viewport.current, content=view?.firstElementChild, point=anchor.current;
    anchor.current=undefined;
    if (!view || !content || !point) return;
    // 连按时从可见的那一帧继续。先定位实际滚动区，过渡只改变绘制，不重排文字或节点。
    content.getAnimations().find(a=>a.id==='diagram-zoom')?.cancel();
    const rect=view.getBoundingClientRect(), target=content.getBoundingClientRect();
    if (!target.width || !target.height) return;
    view.scrollLeft+=target.left+target.width*point.x-rect.left-view.clientLeft-view.clientWidth/2;
    view.scrollTop+=target.top+target.height*point.y-rect.top-view.clientTop-view.clientHeight/2;
    const now=content.getBoundingClientRect(), from=point.box;
    const transform='translate('+(from.left-now.left)+'px,'+(from.top-now.top)+'px) scale('+
      (from.width/now.width)+','+(from.height/now.height)+')';
    play(content,[{transform},{transform:'none'}],{id:'diagram-zoom',duration:timing.quick});
  },[zoom]);
  return (
    <article className="diagram-reader" aria-label="已保存的图示">
      <div className="diagram-name">
        <span>{diagramLabels[spec.type]}</span>
        <strong>{spec.title}</strong>
      </div>
      <div className="diagram-view" ref={viewport} tabIndex={0} role="region" aria-label="图示内容">
        {layout ? <Drawing spec={spec} plan={layout} zoom={zoom} /> : <Comparison spec={spec} zoom={zoom} />}
      </div>
      <div className="diagram-controls">
        <div className="diagram-zoom">
          <button type="button" aria-label="缩小图示" onClick={() => change(-.2)} disabled={zoom <= lower}>−</button>
          <button type="button" aria-label="还原图示" onClick={() => change(0)}>{Math.round(zoom * 100)}%</button>
          <button type="button" aria-label="放大图示" onClick={() => change(.2)} disabled={zoom >= 2}>＋</button>
        </div>
        <SaveHTML id={diagram.id} />
      </div>
      <Sources key={diagram.id} diagram={diagram} messages={messages} onOpen={onOpen} />
      {layout && (
        <details open={fit < 0.72}>
          <summary>文字版</summary>
          <ul>{diagramText(spec).map((text, index) => <li key={index}>{text}</li>)}</ul>
        </details>
      )}
      <Hint id="diagrams.export" className="muted">导出的单个 HTML 文件可离线打开和打印，文件中只含图示内容。</Hint>
    </article>
  );
}

/** 回放只按当时保存的编号读取。节点删掉后保留这一步，绝不根据当前对话重新作图。 */
export function RecordedDiagram({ nodeId, id, onOpen }: {
  nodeId: string; id: string; onOpen?: ReaderProps['onOpen'];
}) {
  const { data, error } = useRead([nodeId, id], signal => getDiagram(nodeId, id, signal),
    cause => cause instanceof ApiError && cause.status === 404
      ? '图示或所在节点已删除，只留下了这一步。' : errorText(cause, '图示读取失败'));
  if (!data && !error) return <p className="muted">正在读取图示…</p>;
  if (data?.id === id && data.nodeId === nodeId)
    return <DiagramReader key={id} diagram={data} onOpen={onOpen} />;
  return <p className="empty-note">{error ?? '图示与回放位置不一致。'}</p>;
}
