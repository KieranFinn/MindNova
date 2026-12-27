import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationNode } from '../../shared/types';
import { usePresence } from '../../shared/usePresence';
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

interface Row { node: ConversationNode; level: number; parent: boolean }

/** 缩进到这一层为止，再深也不往右挤，标题才放得下。 */
const MAX_INDENT = 5;
const LEAVE_MS = 240;
const idOf = (row: Row) => row.node.id;

export const NodeTree = memo(function NodeTree({
  nodes, rootNodeId, activeNodeId, generating, onRootAction, onSelect, onRename, onDelete,
}: NodeTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const { rows, rootCount } = useMemo(() => {
    const children = new Map<string, ConversationNode[]>();
    const roots: ConversationNode[] = [];
    const ordered = Object.values(nodes).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const node of ordered) {
      if (node.parentId && nodes[node.parentId]) children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
      else roots.push(node);
    }
    roots.sort((a, b) => Number(b.id === rootNodeId) - Number(a.id === rootNodeId));
    // 排成一列：收起、展开、增减都只是这一列里少几行、多几行，动起来才一致
    const list: Row[] = [];
    const visit = (node: ConversationNode, level: number) => {
      const below = children.get(node.id) ?? [];
      list.push({ node, level, parent: below.length > 0 });
      if (!collapsed.has(node.id)) below.forEach((child) => visit(child, level + 1));
    };
    roots.forEach((root) => visit(root, 0));
    return { rows: list, rootCount: roots.length };
  }, [nodes, rootNodeId, collapsed]);
  const shown = usePresence(rows, idOf, LEAVE_MS);
  const current = useRef<HTMLDivElement>(null);
  const listed = shown.some(({ item, leaving }) => !leaving && item.node.id === activeNodeId);
  useLayoutEffect(() => {
    const row = current.current;
    const tree = row?.parentElement;
    if (!row || !tree || !listed) return;
    const side = tree.closest<HTMLElement>('.left-sidebar');
    const revealIn = (panel: HTMLElement) => {
      const box = panel.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < box.top) panel.scrollTop -= Math.ceil(box.top - item.top);
      else if (item.bottom > box.bottom) panel.scrollTop += Math.ceil(item.bottom - box.bottom);
    };
    const reveal = () => {
      revealIn(tree);
      // 短窗口里侧栏本身也会滚动。搜索、创建和编辑胶囊时保留输入框的位置。
      if (side && side.scrollHeight > side.clientHeight && !side.matches(':has(input:focus)')) revealIn(side);
    };
    reveal();
    const frame = requestAnimationFrame(reveal);
    const observer = new ResizeObserver(reveal);
    if (side) observer.observe(side);
    observer.observe(tree);
    observer.observe(row);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [activeNodeId, listed]);

  function toggle(nodeId: string) {
    const next = new Set(collapsed);
    if (!next.delete(nodeId)) next.add(nodeId);
    setCollapsed(next);
  }

  return (
    <section className="tree-section">
      <div className="section-heading">
        <span>探索路径 <span className="count-badge">{Object.keys(nodes).length}</span></span>
        {rootCount > 0 && <span><RootActions onOpen={onRootAction} /></span>}
      </div>
      <div className="node-tree">
        {shown.map(({ item: { node, level, parent }, entering, leaving }) => (
          <div
            key={node.id}
            ref={!leaving && node.id === activeNodeId ? current : undefined}
            className={[
              'tree-row', node.id === activeNodeId && 'active', node.virtual && 'virtual',
              entering && 'entering', leaving && 'leaving',
            ].filter(Boolean).join(' ')}
            style={{ paddingLeft: `${Math.min(level, MAX_INDENT) * 12}px` }}
            data-testid={`tree-node-${node.id}`}
            data-selected={node.id === activeNodeId}
            aria-hidden={leaving || undefined}
          >
            <button
              className={`collapse-button ${collapsed.has(node.id) ? 'folded' : ''}`}
              aria-label={`${collapsed.has(node.id) ? '展开' : '折叠'} ${node.title}`}
              aria-expanded={parent ? !collapsed.has(node.id) : undefined}
              disabled={!parent}
              onClick={() => toggle(node.id)}
            ><span>{parent ? '▾' : '·'}</span></button>
            {editingId === node.id ? (
              <NameForm
                className="inline-form" label="重命名节点" submitLabel="保存" initial={node.title}
                onSubmit={(title) => onRename(node, title)} onDone={() => setEditingId(null)}
              />
            ) : (
              <>
                <button className="tree-select" title={node.title} aria-current={node.id === activeNodeId ? 'page' : undefined}
                  onClick={() => onSelect(node.id)}>{node.title}</button>
                {generating.has(node.id)
                  ? <span className="waiting tree-count">生成中</span>
                  : node.virtual ? <span className="tree-count">{node.rounds ? '待确认' : '待探索'}</span>
                    : node.rounds > 0 && <span className="tree-count" key={node.rounds} title={`${node.rounds} 轮对话`}>{node.rounds}</span>}
                {!node.virtual && !node.lockedBy && (
                  <button className="tree-action" aria-label={`重命名节点 ${node.title}`} onClick={() => setEditingId(node.id)}>✎</button>
                )}
                {(node.parentId || rootCount > 1) && !node.lockedBy && (
                  <button className="tree-action delete" aria-label={`删除节点 ${node.title}`} onClick={() => onDelete(node)}>×</button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
});
