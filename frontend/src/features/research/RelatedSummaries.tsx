import { useEffect, useState } from 'react';
import { readPrivateNode, readStream, type Entry, type Link, type PrivateNode } from '../../shared/api/research';
import { checked, label } from './records';

interface Display {
  title: string;
  summary: string;
  kind: string;
  turn: number;
}
interface Props {
  page: PrivateNode;
  item: Entry;
  active: boolean;
  links: Link[];
}

/** 只选这条记录明确引用的摘要。先重新确认区域绑定，只读取同一版本，读取结果不写入索引或其他节点。 */
async function readRelated(page: PrivateNode, item: Entry, signal: AbortSignal) {
  const bound = await readPrivateNode(page.regionId,page.nodeId,signal);
  if (!bound.linked || bound.regionId !== page.regionId || bound.nodeId !== page.nodeId ||
      bound.streamId !== page.streamId || !page.head || bound.head !== page.head ||
      bound.revision !== page.revision || signal.aborted) return;
  const original = bound.items.find(row => row.id === item.id);
  if (!original) return;
  const targets = new Set(original.links.filter(link => item.links.some(edge =>
    edge.to === link.to && edge.rel === link.rel)).map(edge => edge.to));
  if (!targets.size) return;
  const {document: content, revision} = checked(await readStream(bound.streamId, bound.head, signal),bound.head);
  if (revision !== page.revision || signal.aborted) return;
  const summaries = new Map<string,Display>();
  for (const batch of content.batches) {
    for (const row of batch.changes) {
      if (targets.has(row.id)) summaries.set(row.id,{
        title: row.title, summary: row.summary, kind: row.kind, turn: row.source.turn,
      });
    }
  }
  return summaries;
}

export function RelatedSummaries({page,item,active,links}: Props) {
  const [open, show] = useState(false);
  const [result, display] = useState<Map<string,Display> | null>();
  useEffect(() => {
    if (!active || !open) { show(false); display(undefined); return; }
    const stop = new AbortController();
    const cancel = () => { stop.abort(); show(false); display(undefined); };
    window.addEventListener('mindnova:research-change',cancel);
    readRelated(page,item,stop.signal).then(data => {
      if (!stop.signal.aborted) display(data?.size ? data : null);
    }).catch(() => { if (!stop.signal.aborted) display(null); });
    return () => {
      stop.abort();
      window.removeEventListener('mindnova:research-change',cancel);
    };
  }, [page, item, active, open]);

  return <div className="rn-edges">
    <button type="button" className="text-button" aria-expanded={open} onClick={() => show(!open)}>
      {open ? '收起跨专题关联 ↑' : '查看同一脉络中的其他关联 · ' + links.length + ' ↓'}
    </button>
    {open && active && (result === undefined ? <span role="status">正在核对本机资料…</span> :
      !result ? <span role="status">当前版本无法核对该关联。请重新打开专题查看。</span> :
      links.map(edge => {
        const target = result.get(edge.to);
        const id = edge.rel + '/' + edge.to;
        return target ? <details key={id} open={links.length === 1}>
          <summary>{label(edge.rel)} · <bdi>{target.title}</bdi></summary>
          <span>{label(target.kind)} · 第 {target.turn} 轮</span>
          <p dir="auto">{target.summary}</p>
        </details> : <span key={id}>{label(edge.rel)} · 暂无可核对的摘要</span>;
      }))}
  </div>;
}
