import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationNode } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { rowMotion, usePresence } from '../../shared/usePresence';
import { ancestorPath, family } from '../graph/layout';
import { WindowRows, revealRow } from '../../shared/WindowRows';
import { NameForm } from '../../shared/NameForm';
import { RootActions, type RegionNavigation } from './RootActions';

export interface NodeTreeProps extends RegionNavigation {
  rootNodeId?: string;
  onRename: (node: ConversationNode, title: string) => Promise<void>;
  onDelete: (node: ConversationNode) => void;
}

interface Row { node: ConversationNode; level: number; parent: boolean; away: boolean }

/** 缩进到这一层为止，再深也不往右挤，标题才放得下。 */
const MAX_INDENT = 5;
const idOf = (row: Row) => row.node.id;

export const NodeTree = memo(function NodeTree({
  nodes, rootNodeId, activeNodeId, actions, regionId, drag, generating, onRootAction, onSelect, onRename, onDelete,
}: NodeTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { owners, onMap, parked } = actions.spaces;
  const activeShelf = activeNodeId && owners.get(activeNodeId);
  const [folded, fold] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // 仅在选中另一条路径或改换上层时展开，用户自己收起后不会被后续回答反复打开。
  const lineage = useMemo(() => ancestorPath(activeShelf ? parked : onMap, activeNodeId)
    .map(item => item.id).join('/'), [parked, onMap, activeShelf, activeNodeId]);
  useLayoutEffect(() => {
    const ids = lineage.split('/').slice(0, -1);
    if (!ids.length) return;
    setCollapsed(previous => {
      if (!ids.some(id => previous.has(id))) return previous;
      const next = new Set(previous);
      ids.forEach(id => next.delete(id));
      return next;
    });
  }, [lineage]);
  const { roots, children, rootCount } = useMemo(() => {
    const tree = family(Object.values(nodes), owners);
    tree.roots.sort((a, b) => Number(b.id === rootNodeId) - Number(a.id === rootNodeId));
    return tree;
  }, [nodes, rootNodeId, owners]);
  const rows = useMemo(() => {
    const list: Row[] = [];
    const stack = roots.map(node => ({ node, level: 0 })).reverse();
    while (stack.length) {
      const {node, level} = stack.pop()!;
      const below = children.get(node.id);
      list.push({node, level, parent: !!below, away: owners.has(node.id)});
      if (!below || collapsed.has(node.id)) continue;
      for (let i = below.length - 1; i >= 0; i--) stack.push({node: below[i], level: level + 1});
    }
    return list;
  }, [roots, children, owners, collapsed]);
  const shown = usePresence(rows, idOf);
  const [treeRows, freeRows] = useMemo(() => {
    const tree: typeof shown = [], shelf: typeof shown = [];
    for (const row of shown) (row.item.away ? shelf : tree).push(row);
    return [tree, shelf];
  }, [shown]);
  const treeList = useRef<HTMLDivElement>(null);
  const shelfList = useRef<HTMLDivElement>(null);
  useFlip(treeList, treeRows);
  useFlip(shelfList, freeRows);
  const current = useRef<HTMLDivElement>(null);
  const browsing = useRef<string | null>(null);
  const listed = shown.some(({ item, leaving }) => !leaving && item.node.id === activeNodeId);
  useLayoutEffect(() => {
    // 用户正在看上层。重新展开时留在手边，避免跳回仍然选中的末端。
    if (browsing.current === activeNodeId) return;
    browsing.current = null;
    const row = current.current;
    const tree = row?.parentElement;
    if (!row || !tree || !listed) return;
    const side = tree.closest<HTMLElement>('.left-sidebar');
    const reveal = () => {
      revealRow(tree, row);
      // 短窗口里侧栏本身也会滚动。搜索、创建和编辑胶囊时保留输入框的位置。
      if (side && side.scrollHeight > side.clientHeight && !side.matches(':has(input:focus)')) revealRow(side, row);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    if (side) observer.observe(side);
    observer.observe(tree);
    observer.observe(row);
    return () => observer.disconnect();
  }, [activeNodeId, activeShelf, listed, folded]);

  function toggle(nodeId: string) {
    browsing.current = activeNodeId;
    const next = new Set(collapsed);
    if (!next.delete(nodeId)) next.add(nodeId);
    setCollapsed(next);
  }

  const holding = drag.held?.phase === 'held';
  const over = actions.drag.held?.over ?? drag.held?.over?.kind;
  const compact = folded && !activeShelf && !holding && !actions.drag.held;
  const parkedCount = Object.keys(parked).length;
  const mapCount = Object.keys(onMap).length;
  const render = (items: typeof shown, list: typeof treeList) => {
    const keep = [activeNodeId, editingId, actions.drag.held?.node.id]
      .map(id => id ? items.findIndex(row => row.item.node.id === id) : -1);
    return <WindowRows list={list} rows={items} pitch={34} keep={keep}>
      {({ item: { node, level, parent }, enterBy, leaving }, index, total) => (
          <div
            key={node.id}
            ref={!leaving && node.id === activeNodeId ? current : undefined}
            className={[
              'tree-row', node.id === activeNodeId && 'active', node.virtual && 'virtual',
              rowMotion(leaving, enterBy),
            ].filter(Boolean).join(' ')}
            style={{ paddingLeft: `${Math.min(level, MAX_INDENT) * 12}px` }}
            data-testid={`tree-node-${node.id}`}
            data-space-node={node.id} data-flip={node.id} role="listitem"
            aria-setsize={total} aria-posinset={total ? index + 1 : undefined}
            data-grabbed={actions.drag.held?.node.id === node.id || undefined}
            onContextMenu={event => {
              if (editingId === node.id || leaving) return;
              event.preventDefault();
              actions.showMenu(node.id, { x: event.clientX, y: event.clientY });
            }}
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
                  onPointerDown={event => { if (!leaving) actions.drag.press(node, event); }}
                  onClick={event => { if (!event.detail || !actions.drag.justDragged()) onSelect(node.id); }}>{node.title}</button>
                {generating.has(node.id)
                  ? <span className="waiting tree-count">生成中</span>
                  : node.virtual ? <span className="tree-count">{node.rounds ? '待确认' : '待探索'}</span>
                    : node.rounds > 0 ? <span className="tree-count" key={node.rounds} title={`${node.rounds} 轮对话`}>{node.rounds}</span>
                      : !!node.researchCount && <span className="tree-count tree-material" title={`${node.researchCount} 条研究资料`}>
                        {node.researchCount} 条
                      </span>}
                {!node.virtual && !node.lockedBy && (
                  <button className="tree-action" aria-label={`重命名节点 ${node.title}`} onClick={() => setEditingId(node.id)}>✎</button>
                )}
                {(node.parentId || rootCount > 1) && !node.lockedBy && (
                  <button className="tree-action delete" aria-label={`删除节点 ${node.title}`} onClick={() => onDelete(node)}>×</button>
                )}
              </>
            )}
          </div>
        )}
    </WindowRows>;
  };

  return (
    <section className="tree-section" data-region-id={regionId}>
      <div className="section-heading">
        <span>思维脉络 <span className="count-badge">{mapCount}</span></span>
        {rootCount > 0 && <span><RootActions onOpen={onRootAction} /></span>}
      </div>
      <div className="node-tree" ref={treeList} role="list" aria-label="思维脉络" data-space="tree" data-receive={over === 'tree' || undefined}>
        {render(treeRows, treeList)}
        {!mapCount && <p className="tree-drop-note">拖到这里，加入思维星图</p>}
      </div>
      <div className="tree-shelf" data-space="shelf" data-receive={over === 'shelf' || undefined}>
        <button type="button" className="shelf-heading" aria-expanded={!compact}
          disabled={!parkedCount || !!activeShelf} onClick={() => fold(!folded)}>
          <span>{parkedCount ? compact ? '▸' : '▾' : '◇'}</span> 自由区
          {!!parkedCount && <span className="count-badge">{parkedCount}</span>}
          {!parkedCount && <small>拖到这里暂存</small>}
        </button>
        {!compact && !!parkedCount && <div className="node-tree" ref={shelfList} role="list" aria-label="自由区">{render(freeRows, shelfList)}</div>}
      </div>
    </section>
  );
});
