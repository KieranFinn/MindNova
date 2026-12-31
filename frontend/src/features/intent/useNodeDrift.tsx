import { useEffect, useRef, useState } from 'react';
import type { AppModel } from '../../app/useApp';
import { request } from '../../shared/api/core';
import { useAppStore } from '../../shared/store';
import { LEAF_ONLY } from '../../shared/structureGuard';
import { readBook } from './notebook';
import { reviewBudget } from './preferences';
import { driftStage, useLights } from './lights';
import { visit } from '../companion/roam';

type Signal = { stage:1|2; event:string; first:string; direction:string; proof:string };
type Review = { waiting?:boolean } & Partial<Signal>;
type Operation = 'accept'|'undo'|'dismiss';
const path = (id:string) => '/nodes/' + encodeURIComponent(id) + '/drift';

/** 生成中只读本次提问的灯效，分离必须等完整回答和正式凭据。 */
export function useNodeDrift(app:AppModel) {
  const node = app.activeNode;
  const id = node?.id;
  const page = id ? app.chat.pages[id] : undefined;
  const last = page?.messages[page.messages.length - 1];
  const budget = app.settings && reviewBudget(app.settings, app.settings.version ?? -1);
  const eligible = budget && node && !app.capsule && !node.virtual && !node.lockedBy && !node.mergeId;
  const stream = id ? app.chat.streams[id] : undefined;
  const live = eligible && budget.source === 'local' && stream?.status === 'generating' ? stream.requestId : undefined;
  const completed = node && !page?.loading && !page?.error && !app.generating.has(node.id)
    && last?.role === 'assistant' && last.status === 'completed' ? last.id : undefined;
  const message = eligible ? completed : undefined;
  const [report, setReport] = useState<{key:string; signal:Signal}>();
  const [flash, setFlash] = useState<{owner:string; request?:string; event:string; stage:1|2}>();
  const [receipt, setReceipt] = useState<{nodeId:string; originId:string; undo:string}>();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const seen = useRef(new Set<string>());
  const owner = id + '/' + app.settings?.version;
  const key = owner + '/' + (live || message);
  useEffect(() => {
    setReport(undefined);
    if (!id || (!message && !live)) return;
    const url = path(id) + (live ? '/live/' + encodeURIComponent(live) : '?message=' + encodeURIComponent(message!));
    const controller = new AbortController();
    let timer:number;
    const poll = async (n:number) => {
      try {
        const r = await request<Review>(url, 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (!live && !r.waiting && (n || r.waiting !== false)) {
          window.dispatchEvent(new CustomEvent('mindnova:node-reviewed', {detail:id}));
        }
        if (r.stage && r.event) {
          if ((live || r.event === message) && !seen.current.has(r.event)) {
            seen.current.add(r.event);
            if (seen.current.size > 64) seen.current.delete(seen.current.values().next().value!);
            setFlash({owner, request:live, event:r.event, stage:r.stage});
          }
          if (!live && r.first && r.direction && r.proof) {
            setReport({ key, signal:{stage:r.stage, event:r.event, first:r.first, direction:r.direction, proof:r.proof} });
          }
        } else if ((r.waiting && n < (live ? 32 : 90)) || (!n && r.waiting === false)) {
          timer = window.setTimeout(() => void poll(n + 1), Math.min(240 + n * 180, live ? 800 : 1600));
        }
      } catch { /* 整理失败不妨碍输入和发送。 */ }
    };
    timer = window.setTimeout(() => void poll(0), 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id, message, live, key, owner]);

  const lights = useLights();
  const duration = flash && lights[driftStage(flash.stage)].ms;
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(undefined), duration);
    return () => window.clearTimeout(timer);
  }, [flash,duration]);

  const signal = report?.key === key ? report.signal : undefined;
  const back = receipt?.nodeId === id && node?.rounds === 2 ? receipt : undefined;
  const parents = app.actions.spaces.parents;
  const blocked = (action: Operation) => action !== 'dismiss' && !!id &&
    (parents.has(id) || (action === 'undo' && !!back && parents.has(back.originId)));
  const choose = async (action:Operation) => {
    const proof = action === 'undo' ? back?.undo : signal?.proof;
    if (lock.current || !proof || !node || !id || useAppStore.getState().activeNodeId !== id) return;
    if (blocked(action)) return app.setNotice(LEAF_ONLY);
    lock.current = true;
    setPending(true);
    try {
      const result = await request<{nodeId:string; undo?:string}>(path(id),'POST',{action,proof});
      setReport(current => current?.key === key ? undefined : current);
      if (action === 'dismiss') return;
      const moved = signal ? [signal.first, signal.event] : [];
      // 跨节点后旧预测不再适用。随这些回答保存的手写内容仍可在「未发送」里找回。
      for (const p of readBook(node).pages) {
        if (action !== 'undo' && !moved.includes(p.answer)) continue;
        for (const [slot, edit] of Object.entries(p.edits)) {
          if (edit.text.trim()) app.composer.keepUnsent(id + ':' + p.id + ':' + slot, edit.text);
        }
      }
      if (action === 'undo') {
        const draft = app.composer.drafts.getState()[id];
        if (draft) app.composer.keepUnsent(id + ':undo', draft);
        app.composer.dropDrafts([id]);
        const origin = app.nodes[result.nodeId];
        if (origin) app.intentEngine.invalidate(origin, [], false);
      }
      setReceipt(result.undo ? {nodeId:result.nodeId, originId:id, undo:result.undo} : undefined);
      const affected = [id, result.nodeId];
      app.intentEngine.invalidate(node, moved, action === 'undo');
      if (app.dock.saved && affected.includes(app.dock.saved.nodeId)) app.dock.release(app.dock.saved.id);
      app.chat.forget(affected);
      const active = useAppStore.getState();
      if (active.activeNodeId === id && active.activeRegionId === node.regionId) app.openNode(result.nodeId);
      await app.workspace.refresh();
      if (action === 'accept') visit('drift',{place:'node:'+result.nodeId,act:'wave',away:true},4200);
    } catch (e) {
      app.setNotice(e instanceof Error ? e.message : '暂时无法分离，原对话已保留。');
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const pulse = flash?.owner === owner && (live ? flash.request === live : flash.event === message)
    ? flash.stage : undefined;
  const button = (action:Operation, text:string) =>
    <button type="button" className="text-button" disabled={pending || blocked(action)} title={blocked(action) ? LEAF_ONLY : undefined}
      onClick={() => void choose(action)}>{text}</button>;
  const answers = signal?.stage === 2 ? page?.messages.filter(m => m.role === 'assistant' && m.status === 'completed') : undefined;
  const numbers = answers?.flatMap((m, i) => m.id === signal?.first || m.id === signal?.event ? [i+1] : []);
  const banner = signal?.stage === 2 && numbers?.length === 2 ? (
    <div className="drift-offer" role="status">
      <span>将第 {numbers.join('、')} 轮从当前对话拆出，单独放入</span>
      <span className="drift-candidate"><span aria-hidden="true">◇ </span>{signal.direction}</span>
      {blocked('accept') && <small>{LEAF_ONLY}</small>}
      {button('accept','移至自由区')}{button('dismiss','忽略')}
    </div>
  ) : back && completed ? (
    <div className="drift-offer" role="status">
      <span>已将两轮对话移至自由区</span>{button('undo','撤销')}
      {blocked('undo') && <small>{LEAF_ONLY}</small>}
    </div>
  ) : null;
  return {pulse,banner,pending};
}
