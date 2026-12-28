import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AppModel } from '../../app/useApp';
import { canDetach, whyParent } from './model';
import { isComposingKey } from '../../shared/keyboard';
import { Modal } from '../../shared/Modal';

export function SpaceOverlay({ app }: { app: AppModel }) {
  const { actions } = app;
  const { menu, drag, blocked, notice, dismiss, setBlocked } = actions;
  const target = blocked && app.nodes[blocked.id];
  const park = target && !actions.spaces.owners.has(target.id) && !target.virtual;
  return (
    <>
      {drag.held && (
        <div ref={drag.paint} aria-hidden="true" className="move-shadow">
          <span>{drag.held.node.title}</span>
          {drag.held.over === 'capsules' && <small>{drag.held.node.adoptionVersion ? '退回灵感胶囊 · 临时保存' : '仅能退回原胶囊'}</small>}
          {drag.held.over === 'shelf' && <small>移入自由区</small>}
          {drag.held.over === 'tree' && <small>思维脉络</small>}
        </div>
      )}
      {menu && <SpaceMenu app={app} />}
      {notice && !blocked && !menu && !drag.held && !app.notice && (
        <div className="move-receipt" role="status">
          <span>{notice.label}</span>
          <button type="button" title="撤销上一步移动 ⌘Z" onClick={() => void actions.undo()}>撤销</button>
          <button type="button" aria-label="关闭提示" onClick={dismiss}>×</button>
        </div>
      )}
      {blocked && (
        <Modal title="暂时无法退回灵感胶囊" onClose={() => setBlocked(null)}>
          <p>{blocked.message}。对话和原位置已保留。</p>
          {park && (
            <p className="muted">也可以暂存到本区域的自由区，连同已有分支和来源一起保留。</p>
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

function SpaceMenu({ app }: { app: AppModel }) {
  const { actions } = app;
  const { menu, close, spaces, move, connect, restoreCapsule, adopt, latest, undo } = actions;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!menu || !el) return;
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
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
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
  const above = other && whyParent(spaces.onMap, other.id, id);
  const below = other && whyParent(spaces.onMap, id, other.id);
  return (
    <div className="space-menu" role="group" aria-label="整理思路" ref={panel}
      onContextMenu={event => event.preventDefault()}
      onBlur={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close(); }}>
      <strong>{node?.title ?? capsule?.title}</strong>
      {!other && <button onClick={() => { close(); (node ? app.selectPath : app.openCapsule)(id); }}>打开对话</button>}
      {other && node ? (
        <>
          <button disabled={!!above} title={above || undefined} onClick={() => connect(other.id, id)}>成为「{other.title}」的上层</button>
          <button disabled={!!below} title={below || undefined} onClick={() => connect(id, other.id)}>归到「{other.title}」下面</button>
          {above && below && <small>{above}</small>}
          <button onClick={close}>取消</button>
        </>
      ) : node ? (
        <>
          {(!node.virtual || away) && <button onClick={() => move(id, away ? 'main' : 'independent')}>
            {away ? (away === id ? '移回思维星图' : '随上层移回思维星图') : '暂存到自由区'}
          </button>}
          {!away && canDetach(node) && <button onClick={() => connect(id, null)}>独立成一条思路</button>}
          {node.adoptionVersion && <button title="退回后临时保存，队列已满时不会移除已有胶囊" onClick={() => void restoreCapsule(node)}>退回灵感胶囊</button>}
        </>
      ) : capsule && app.activeRegion && (
        <>
          <button onClick={() => adopt(capsule, 'independent')}>收进当前区域的自由区</button>
          <button onClick={() => adopt(capsule, 'main')}>在思维星图展开</button>
        </>
      )}
      {latest && !other && <button className="move-undo" onClick={() => void undo()}>撤销上一步移动 <small>⌘Z</small></button>}
    </div>
  );
}
