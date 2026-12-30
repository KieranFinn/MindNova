import { useTaskLabels } from '../analysis/BackgroundTasks';
import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ConversationNode } from '../../shared/types';
import { onPhone } from '../../shared/shell';
import { useEvent } from '../../shared/useEvent';
import { useAppStore } from '../../shared/store';
import { useFlip } from '../../shared/useFlip';
import { rowMotion, usePresence } from '../../shared/usePresence';
import { ancestorPath, family } from '../graph/layout';
import { WindowRows, revealRow } from '../../shared/WindowRows';
import { useRovingList } from '../../shared/useRovingList';
import { ShelfDivider } from '../../shared/ShelfDivider';
import { RootActions, type RegionNavigation } from './RootActions';

interface NodeTreeProps extends RegionNavigation {
  rootNodeId?: string;
}

interface Row { node: ConversationNode; level: number; parent: boolean; away: boolean }

/** 缩进到这一层为止，再深也不往右挤，标题才放得下。 */
const MAX_INDENT = 5;
const idOf = (row: Row) => row.node.id;

export const NodeTree = memo(function NodeTree({
  nodes, rootNodeId, activeNodeId, actions, regionId, drag, generating, onRootAction, onSelect,
}: NodeTreeProps) {
  const tasks = useTaskLabels();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { owners, onMap, parked } = actions.spaces;
  const activeShelf = activeNodeId && owners.get(activeNodeId);
  const [folded, fold] = useState(false);
  const browsing = useRef(false);
  const reselected = useAppStore(state => state.nodeReselection);
  // 主动定位（包括再次选中当前节点）或路径变化才展开。普通刷新保留手动折叠。
  const lineage = useMemo(() => ancestorPath(activeShelf ? parked : onMap, activeNodeId)
    .map(item => item.id).join('/'), [parked, onMap, activeShelf, activeNodeId]);
  useLayoutEffect(() => {
    browsing.current = false;
    const ids = lineage.split('/').slice(0, -1);
    if (!ids.length) return;
    setCollapsed(previous => {
      if (!ids.some(id => previous.has(id))) return previous;
      const next = new Set(previous);
      ids.forEach(id => next.delete(id));
      return next;
    });
  }, [lineage, activeShelf, reselected]);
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
  const treeList = useRovingList();
  const shelfList = useRovingList();
  useFlip(treeList, treeRows);
  useFlip(shelfList, freeRows);
  const current = useRef<HTMLDivElement>(null);
  const listed = shown.some(({ item, leaving }) => !leaving && item.node.id === activeNodeId);
  useLayoutEffect(() => {
    // 用户正在看上层。重新展开时留在手边，避免跳回仍然选中的末端。
    if (browsing.current) return;
    const row = current.current;
    const tree = row?.parentElement;
    if (!row || !tree || !listed) return;
    const side = tree.closest<HTMLElement>('.left-sidebar');
    const reveal = () => {
      if (browsing.current) return;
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
  }, [activeNodeId, activeShelf, lineage, reselected, listed, folded]);

  const toggle = useEvent((nodeId: string) => {
    browsing.current = true;
    const next = new Set(collapsed);
    if (!next.delete(nodeId)) next.add(nodeId);
    setCollapsed(next);
  });
  const select = useEvent((id: string, detail: number) => {
    if (!detail || !actions.drag.justDragged()) onSelect(id);
  });

  const holding = drag.held?.phase === 'held';
  const over = actions.drag.held?.over ?? drag.held?.over?.kind;
  const compact = folded && !activeShelf && !holding && !actions.drag.held;
  const parkedCount = Object.keys(parked).length;
  const mapCount = Object.keys(onMap).length;
  const render = (items: typeof shown, list: typeof treeList) => {
    const keep = [activeNodeId, actions.menu?.id, actions.drag.held?.node.id]
      .map(id => id ? items.findIndex(row => row.item.node.id === id) : -1);
    // Home / End 必须能一次到达真实首尾，即使列表只绘制了屏幕附近的行。
    keep.push(0, items.length - 1);
    return <WindowRows list={list} rows={items} pitch={onPhone ? 46 : 34} keep={keep} threshold={onPhone ? 80 : undefined}>
      {({ item: { node, level, parent }, enterBy, leaving }, index, total) => (
        <TreeRow key={node.id} node={node} level={level} parent={parent} leaving={leaving}
          motion={rowMotion(leaving, enterBy)} index={index} total={total} current={current}
          active={node.id === activeNodeId} folded={collapsed.has(node.id)} open={actions.menu?.id === node.id}
          generating={generating.has(node.id)} task={tasks.get(node.id)} grabbed={actions.drag.held?.node.id === node.id}
          toggle={toggle} select={select} press={actions.drag.press} showMenu={actions.showMenu} />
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
        {!onPhone && !mapCount && <p className="tree-drop-note">拖到这里，加入图谱</p>}
      </div>
      {!compact && <ShelfDivider slot="tree" />}
      <div className="tree-shelf" data-space="shelf" data-receive={over === 'shelf' || undefined}>
        <button type="button" className="shelf-heading" aria-expanded={!compact}
          disabled={!parkedCount || !!activeShelf} onClick={() => fold(!folded)}>
          <span>{parkedCount ? compact ? '▸' : '▾' : '◇'}</span> 自由区
          {!!parkedCount && <span className="count-badge">{parkedCount}</span>}
          {!onPhone && !parkedCount && <small>拖到这里暂存</small>}
        </button>
        {!compact && !!parkedCount && <div className="node-tree" ref={shelfList} role="list" aria-label="自由区">{render(freeRows, shelfList)}</div>}
      </div>
    </section>
  );
});

type TreeRowProps = Pick<Row, 'node' | 'level' | 'parent'> & {
  leaving: boolean;
  motion: string;
  index: number;
  total?: number;
  current: RefObject<HTMLDivElement>;
  active: boolean;
  folded: boolean;
  open: boolean;
  generating: boolean;
  grabbed: boolean;
  task?: string;
  toggle(id: string): void;
  select(id: string, detail: number): void;
  press: RegionNavigation['actions']['drag']['press'];
  showMenu: RegionNavigation['actions']['showMenu'];
};

// 切换时只更新状态有变化的行，保留其他节点的焦点、手势和动画。
const TreeRow = memo(function TreeRow({
  node, level, parent, leaving, motion, index, total, current, active, folded, open,
  generating, task, grabbed, toggle, select, press, showMenu,
}: TreeRowProps) {
  const depth = Math.min(level, MAX_INDENT);
  return (
    <div
      ref={!leaving && active ? current : undefined}
      className={['tree-row', active && 'active', node.virtual && 'virtual', motion].filter(Boolean).join(' ')}
      style={{ paddingLeft: onPhone ? `min(${depth * 3.5}%, ${depth * 12}px)` : depth * 12 }}
      data-testid={`tree-node-${node.id}`}
      data-space-node={node.id} data-flip={node.id} role="listitem" data-roving-item=""
      aria-setsize={total} aria-posinset={total ? index + 1 : undefined}
      data-grabbed={grabbed || undefined}
      onContextMenu={event => {
        if (leaving) return;
        event.preventDefault();
        showMenu(node.id, { x: event.clientX, y: event.clientY });
      }}
      data-selected={active}
      aria-hidden={leaving || undefined}
    >
      <button
        className={`collapse-button ${folded ? 'folded' : ''}`}
        aria-label={`${folded ? '展开' : '折叠'} ${node.title}`}
        aria-expanded={parent ? !folded : undefined}
        disabled={!parent}
        onClick={() => toggle(node.id)}
      ><span>{parent ? '▾' : '·'}</span></button>
      <button className="tree-select" title={node.title} data-roving-primary="" aria-current={active ? 'page' : undefined}
        onPointerDown={event => { if (!leaving) press(node, event); }}
        onClick={event => select(node.id, event.detail)}>{node.title}</button>
      {generating
        ? <span className="waiting tree-count" role="img" aria-label="正在回答" />
        : task ? <span className="tree-count tree-material">{task}</span>
        : node.virtual ? <span className="tree-count">{node.rounds ? '待确认' : '待探索'}</span>
          : node.rounds > 0 ? <span className="tree-count" key={node.rounds} title={`${node.rounds} 轮对话`}>{node.rounds}</span>
            : !!node.researchCount && <span className="tree-count tree-material" title={`${node.researchCount} 条研究资料`}>
              {node.researchCount} 条
            </span>}
      <button className="tree-action" aria-label={`节点操作 ${node.title}`}
        aria-expanded={open} onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          showMenu(node.id, { x: rect.left, y: rect.bottom });
        }}>⋯</button>
    </div>
  );
});
