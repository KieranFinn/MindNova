import { useState } from 'react';
import { Modal } from '../../shared/Modal';
import type { RelationKind, SemanticRelation, Template } from '../../shared/types';
import { kindChoices, relationLabels, symmetric } from '../relations/kinds';
import type { Topic } from '../graph/layout';
import type { Filter } from './projection';
import type { Direction } from './network';

export const templates: Record<Template, string> = {
  all: '全部联系', study: '学习路径', cause: '因果关系', debate: '争议观点', community: '主题群落', analogy: '跨领域类比',
};
type Titles = Record<string, Topic>;

export function Filters({ filter, onChange, onClose, template, focus }: {
  filter: Filter; onChange: (filter: Filter) => void; onClose: () => void; template: Template; focus?: string;
}) {
  const [choice, set] = useState(filter);
  return <Modal title="筛选关系网" onClose={onClose}>
    <div className="field-group">
      {template === 'all' && <label>联系类型
        <select value={choice.kind ?? 'all'} onChange={e => set({ ...choice, kind: e.target.value as RelationKind | 'all' })}>
          <option value="all">全部类型</option>
          {kindChoices.map(kind => <option key={kind} value={kind}>{relationLabels[kind]}</option>)}
        </select>
      </label>}
      <label>范围
        <select value={choice.nearby ? 'nearby' : 'all'} onChange={e => set({ ...choice, nearby: e.target.value === 'nearby' })}>
          <option value="all">整个区域</option>
          {focus && <option value="nearby">只看「{focus}」和直接联系</option>}
        </select>
      </label>
      {focus && <label>相对「{focus}」的方向
        <select value={choice.direction ?? 'any'} onChange={e => set({ ...choice, direction: e.target.value as Direction })}>
          <option value="any">不限方向</option><option value="out">从这里出发</option><option value="in">指向这里</option>
        </select>
      </label>}
    </div>
    <div className="modal-actions">
      <button className="button secondary" onClick={() => onChange({})}>重置</button>
      <button className="button primary" onClick={() => onChange(choice)}>应用筛选</button>
    </div>
  </Modal>;
}

export function LinkList({ nodes, edges, onVisit, onClose }: {
  nodes: Titles; edges: SemanticRelation[]; onClose: () => void;
  onVisit: (nodeId: string, messageId: string, quote: string) => void;
}) {
  return <Modal title="联系详情" onClose={onClose} wide>
    <div className="view-details">
      {edges.map(edge => <article key={edge.id}>
        <strong>{nodes[edge.fromId]?.title} {symmetric.has(edge.kind) ? '↔' : '→'} {nodes[edge.toId]?.title}</strong>
        <p><b>{relationLabels[edge.kind]}</b>　{edge.reason}</p>
        {(edge.fromCondition || edge.toCondition) && <p>条件　{[edge.fromCondition, edge.toCondition].filter(Boolean).join(' / ')}</p>}
        {edge.mechanism && <p>机制　{edge.mechanism}</p>}
        {[...edge.evidence.from, ...edge.evidence.to].map((proof, index) =>
          <button className="relation-quote" key={index} onClick={() => onVisit(proof.nodeId, proof.messageId, proof.quote)}>
            {nodes[proof.nodeId]?.title} · {proof.quote}
          </button>)}
      </article>)}
      {!edges.length && <p>这个范围里还没有已确认的联系。</p>}
    </div>
  </Modal>;
}

export function FindNode({ nodes, onSelect, onClose }: { nodes: Titles; onSelect: (key: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const found = Object.values(nodes).filter(node => node.title.toLowerCase().includes(q.trim().toLowerCase()));
  return <Modal title="定位节点" onClose={onClose}>
    <input data-modal-focus aria-label="按标题查找" value={q} onChange={e => setQ(e.target.value)} placeholder="按标题查找" />
    <div className="view-choices">
      {found.map(node => <button key={node.id} className="view-member" onClick={() => onSelect(node.id)}>{node.title}</button>)}
      {!found.length && <p>没有找到这个标题。</p>}
    </div>
  </Modal>;
}
