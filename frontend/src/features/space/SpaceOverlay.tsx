import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppModel } from '../../app/useApp';
import { canDetach, dragOrders, fromAnswer, PARKED_PARENT } from './model';
import { LEAF_ONLY } from '../../shared/structureGuard';
import { NameForm } from '../../shared/NameForm';
import { isComposingKey } from '../../shared/keyboard';
import { Modal } from '../../shared/Modal';
import { Perch } from '../companion/Companion';

export function SpaceOverlay({ app }: { app: AppModel }) {
  const { actions } = app;
  const { menu, drag, blocked, notice, dismiss, setBlocked } = actions;
  const [editing, edit] = useState<string>();
  const renamed = editing && app.nodes[editing];
  const target = blocked && app.nodes[blocked.id];
  const park = target && !actions.spaces.owners.has(target.id) && !actions.spaces.parents.has(target.id) && !target.virtual;
  return (
    <>
      {drag.held && (
        <div ref={drag.paint} aria-hidden="true" className="move-shadow">
          <Perch place="hand"/>
          <span>{drag.held.node.title}</span>
          {drag.held.blocked ? <small>{drag.held.blocked}</small> :
            fromAnswer(drag.held.node) && !drag.held.over && <small>从回答分出的分支，层级固定</small>}
          {drag.held.over === 'capsules' && <small>{drag.held.node.adoptionVersion ? '退回灵感胶囊 · 保留对话' : '仅能退回原胶囊'}</small>}
          {drag.held.over === 'shelf' && <small>移入自由区</small>}
          {drag.held.over === 'tree' && <small>思维脉络</small>}
        </div>
      )}
      {menu && <SpaceMenu app={app} rename={edit} />}
      {renamed && <Modal title="改名" onClose={() => edit(undefined)}>
        <NameForm className="inline-form" label="重命名节点" submitLabel="保存" initial={renamed.title} cancel
          onSubmit={title => app.workspace.renameNode(renamed,title)} onDone={() => edit(undefined)} />
      </Modal>}
      {notice && !blocked && !menu && !drag.held && !app.notice && (
        <div className="move-receipt" role="status">
          <span>{notice.label}</span>
          <button type="button" disabled={actions.undoBlocked} title={actions.undoBlocked ? LEAF_ONLY : '撤销上一步移动 ⌘Z'} onClick={() => void actions.undo()}>撤销</button>
          <button type="button" aria-label="关闭提示" onClick={dismiss}>×</button>
        </div>
      )}
      {blocked && (
        <Modal title="暂时无法退回灵感胶囊" onClose={() => setBlocked(null)}>
          <p>{blocked.message}。对话和原位置已保留。</p>
          {park && (
            <p className="muted">也可以暂存到本区域的自由区，保留对话和来源。</p>
          )}
          <div className="modal-actions">
            <button className="button secondary" onClick={() => setBlocked(null)}>关闭</button>
            {park && (
              <button className="button primary" onClick={() => {
                setBlocked(null);
                actions.move(target.id, 'independent');
              }}>暂存到自由区</button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

function SpaceMenu({ app, rename }: { app: AppModel; rename: (id:string) => void }) {
  const { actions } = app;
  const { menu, close, spaces, move, connect, restoreCapsule, adopt, latest, undo } = actions;
  const panel = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement>();
  useLayoutEffect(() => {
    const el = panel.current;
    if (!menu || !el) return;
    const focus = el.ownerDocument.activeElement;
    if (focus instanceof HTMLElement && !el.contains(focus)) origin.current = focus;
    const bounds = el.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(menu.x, innerWidth - bounds.width - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(menu.y, innerHeight - bounds.height - 8)) + 'px';
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    window.addEventListener('pointerdown', event => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) close();
    }, options);
    window.addEventListener('keydown', event => {
      if (isComposingKey(event)) return;
      if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
        const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        const i = items.indexOf(event.target as HTMLButtonElement);
        if (i === -1) return;
        event.preventDefault();
        event.stopPropagation();
        const delta = event.key === 'ArrowUp' ? -1 : 1;
        items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1 : (i+items.length+delta)%items.length]?.focus();
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      origin.current?.focus({preventScroll:true});
    }, options);
    window.addEventListener('blur', close, { signal: listeners.signal });
    window.addEventListener('resize', close, options);
    return () => listeners.abort();
  }, [close]);
  if (!menu) return null;
  const { id } = menu;
  const node = app.nodes[id];
  const capsule = app.capsules.find(item => item.id === id);
  const other = menu.otherId ? spaces.onMap[menu.otherId] : null;
  if (!node && !capsule) return null;
  const away = spaces.owners.get(id);
  const parent = spaces.parents.has(id);
  const inherited = !!away && away !== id;
  const children = parent ? Object.values(app.nodes).filter(child => child.parentId === id) : [];
  const {above,below} = other ? dragOrders(spaces.onMap,id,other.id,spaces.parents) : {above:'',below:''};
  const canMeet = other && node && !app.merging.why(id, other.id);
  const writable = node && !node.lockedBy;
  const canDelete = writable && (node.parentId || Object.values(app.nodes).some(n => !n.parentId && n.id !== id));
  return (
    <div className="space-menu" role="group" aria-label="整理思路" ref={panel}
      onContextMenu={event => event.preventDefault()}
      onBlur={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close(); }}>
      <strong>{node?.title ?? capsule?.title}</strong>
      {!other && <button onClick={() => { close(); (node ? app.selectPath : app.openCapsule)(id); }}>打开对话</button>}
      {other && node ? (
        <>
          {!above && <button onClick={() => connect(other.id, id)}>成为「{other.title}」的上层</button>}
          {!below && <button onClick={() => connect(id, other.id)}>归到「{other.title}」下面</button>}
          {canMeet && <>
            <button onClick={() => { close(); app.merging.meet(id,other.id,'merge'); }}>融合</button>
            <button onClick={() => { close(); app.merging.meet(id,other.id,'extend'); }}>延伸</button>
          </>}
          {parent || spaces.parents.has(other.id) ? <small>只能把无子节点的思路挂到上层。融合和延伸要求双方都没有子节点。</small>
            : above && below && !canMeet && <small>{above}</small>}
          <button onClick={close}>取消</button>
        </>
      ) : node ? (
        <>
          {writable && !node.virtual && <>
            <button aria-label={`重命名节点 ${node.title}`} onClick={() => { close(); rename(id); }}>改名</button>
            <button disabled={!node.rounds} title={node.rounds ? app.intentEngine.trigger.note : '有完整回答后可分支'}
              onClick={() => { close(); app.branchLatest(id); }}>从最近回答分支</button>
          </>}
          {parent ? <small>{LEAF_ONLY}
            {children.some(child => !spaces.parents.has(child.id) && canDetach(child)) && '可先将子节点独立成一条思路。'}
            {children.some(fromAnswer) && '回答分支不能改挂，要保留分支就需保留上层。'}
          </small> : inherited && <small>{canDetach(node) ? '跟随上层暂存，可先独立成一条思路。' : PARKED_PARENT}</small>}
          {(!node.virtual || away) && <button disabled={parent || inherited} onClick={() => move(id, away ? 'main' : 'independent')}>
            {away ? '移回图谱' : '暂存到自由区'}
          </button>}
          {canDetach(node) && <button disabled={parent} onClick={() => connect(id, null)}>独立成一条思路</button>}
          {node.adoptionVersion && <button disabled={parent} title={parent ? LEAF_ONLY : '退回后保留对话和草稿，已有胶囊也会保留'} onClick={() => void restoreCapsule(node)}>退回灵感胶囊</button>}
        </>
      ) : capsule && app.activeRegion && (
        <>
          <button onClick={() => adopt(capsule, 'independent')}>收进当前区域的自由区</button>
          <button onClick={() => adopt(capsule, 'main')}>在图谱展开</button>
        </>
      )}
      {latest && !other && <button className="move-undo" disabled={actions.undoBlocked} title={actions.undoBlocked ? LEAF_ONLY : undefined}
        onClick={() => void undo()}>撤销上一步移动 <small>⌘Z</small></button>}
      {node && canDelete && !other && <button className="remove-node" disabled={parent} aria-label={`删除节点 ${node.title}`}
        onClick={() => { close(); app.removal.askNode(node); }}>删除</button>}
      {capsule && !other && <button className="remove-node" aria-label={`删除灵感胶囊 ${capsule.title}`}
        onClick={() => { close(); app.removal.setDeletion({ type:'capsule', capsule }); }}>删除</button>}
    </div>
  );
}
