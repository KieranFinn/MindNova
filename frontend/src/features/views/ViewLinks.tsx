import { useState } from 'react';
import { Modal } from '../../shared/Modal';
import { isSubmitKey } from '../../shared/keyboard';
import type { Topic } from '../graph/layout';
import { ChoiceRows } from './ChoiceRows';

export function FindNode({ nodes, onSelect, onClose }: { nodes: Topic[]; onSelect: (key: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const found = query ? nodes.filter(node => node.title.toLowerCase().includes(query)) : nodes;
  return <Modal title="定位节点" onClose={onClose}>
    <input className="node-search" data-modal-focus aria-label="按标题查找" value={q} onChange={e => setQ(e.target.value)} placeholder="按标题查找"
      onKeyDown={event => {
        if (found.length !== 1 || !isSubmitKey(event.nativeEvent)) return;
        event.preventDefault();
        onSelect(found[0].id);
      }} />
    <ChoiceRows rows={found} query={query}>{node =>
      <button type="button" className="view-member" onClick={() => onSelect(node.id)}>{node.title}</button>}
    </ChoiceRows>
    {!found.length && <p role="status">没有找到这个标题。</p>}
  </Modal>;
}
