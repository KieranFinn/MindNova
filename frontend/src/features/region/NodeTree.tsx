import { memo, useMemo, useState, type ReactNode } from 'react';
import type { ConversationNode } from '../../shared/types';
import { NameForm } from './NameForm';
import { RootActions, type RootAction } from './RootActions';

export interface NodeTreeProps {
  nodes: Record<string, ConversationNode>;
  rootNodeId?: string;
  activeNodeId: string | null;
  /** 正在生成回答的节点，后台跑着也看得见。 */
  generating: Set<string>;
  onRootAction: (action: RootAction) => void;
  onSelect: (nodeId: string) => void;
  onRename: (node: ConversationNode, title: string) => Promise<void>;
  onDelete: (node: ConversationNode) => void;
}

/** 缩进到这一层为止，再深也不往右挤，标题才放得下。 */
const MAX_INDENT = 8;

export const NodeTree = memo(function NodeTree({
  nodes, rootNodeId, activeNodeId, generating, onRootAction, onSelect, onRename, onDelete,
}: NodeTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const { roots, children } = useMemo(() => {
    const groups = new Map<string, ConversationNode[]>();
    const top: ConversationNode[] = [];
    const ordered = Object.values(nodes).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const node of ordered) {
      if (node.parentId && nodes[node.parentId]) groups.set(node.parentId, [...(groups.get(node.parentId) ?? []), node]);
      else top.push(node);
    }
    top.sort((a, b) => Number(b.id === rootNodeId) - Number(a.id === rootNodeId));
    return { roots: top, children: groups };
  }, [nodes, rootNodeId]);

  function toggle(nodeId: string) {
    const next = new Set(collapsed);
    if (!next.delete(nodeId)) next.add(nodeId);
    setCollapsed(next);
  }

  function renderNode(node: ConversationNode, level: number): ReactNode {
    const below = children.get(node.id) ?? [];
    const folded = collapsed.has(node.id);
    return (
      <div key={node.id}>
        <div
          className={`tree-row ${node.id === activeNodeId ? 'active' : ''} ${node.virtual ? 'virtual' : ''}`}
          style={{ paddingLeft: `${6 + Math.min(level, MAX_INDENT) * 14}px` }}
          data-testid={`tree-node-${node.id}`}
          data-selected={node.id === activeNodeId}
        >
          <button
            className="collapse-button"
            aria-label={`${folded ? '展开' : '折叠'} ${node.title}`}
            disabled={!below.length}
            onClick={() => toggle(node.id)}
          >{below.length ? (folded ? '▸' : '▾') : '·'}</button>
          {editingId === node.id ? (
            <NameForm
              className="inline-form" label="重命名节点" submitLabel="保存" initial={node.title}
              onSubmit={(title) => onRename(node, title)} onDone={() => setEditingId(null)}
            />
          ) : (
            <>
              <button className="tree-select" title={node.title} onClick={() => onSelect(node.id)}>{node.title}</button>
              {generating.has(node.id)
                ? <span className="pulse tree-count">生成中</span>
                : node.virtual ? <span className="tree-count">{node.rounds ? '待确认' : '待探索'}</span>
                  : node.rounds > 0 && <span className="tree-count" title={`${node.rounds} 轮对话`}>{node.rounds}</span>}
              {!node.virtual && (
                <button className="tree-action" aria-label={`重命名节点 ${node.title}`} onClick={() => setEditingId(node.id)}>✎</button>
              )}
              {(node.parentId || roots.length > 1) && (
                <button className="tree-action delete" aria-label={`删除节点 ${node.title}`} onClick={() => onDelete(node)}>×</button>
              )}
            </>
          )}
        </div>
        {!folded && below.map((child) => renderNode(child, level + 1))}
      </div>
    );
  }

  return (
    <section className="tree-section">
      <div className="section-heading">
        <span>探索路径 <span className="count-badge">{Object.keys(nodes).length}</span></span>
        {roots.length > 0 && <span><RootActions onOpen={onRootAction} /></span>}
      </div>
      <div className="node-tree" key={rootNodeId}>{roots.map((node) => renderNode(node, 0))}</div>
    </section>
  );
});
