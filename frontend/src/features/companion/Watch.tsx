import { useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { AppModel } from '../../app/useApp';
import { choose, follow, forget, goHome, leave, placeBranch, show, visit, wait, waiting } from './roam';
import { useListening } from './listen';
import { HOME } from './route';
import { useCompanion } from './signals';

const at = (id:string) => 'node:'+id;

/** 侧栏是否露着。抽屉只看有没有打开，退场动画期间已经不算。 */
function shows(app:AppModel, side:'left'|'right') {
  const panel = app.shell.current?.querySelector('.'+side+'-sidebar');
  if (!panel) return false;
  const style = getComputedStyle(panel);
  return style.position === 'fixed' ? app.drawer === side : style.visibility !== 'hidden';
}

/** 新东西到时侧栏收着，才去那里等。已经看得见的不算新。一条只等一次。 */
function useArrival(place:'idea'|'branch', id:string|undefined, open:()=>boolean) {
  const missed = useRef(new Map<string,boolean>());
  useLayoutEffect(()=>{
    if (!id) return;
    const known = missed.current;
    if (!known.has(id)) {
      known.set(id,!open());
      if (known.size > 64) known.delete(known.keys().next().value!);
    }
    if (!known.get(id)) return;
    wait(place);
    return ()=>{
      // 点开会先把它移出队列。其余情况是建议自己收走了，再出现时继续等。
      if (!waiting().includes(place)) known.set(id,false);
      forget(place);
    };
  // 只在编号变化时判断，之后开合侧栏不改变它算不算新。
  },[place,id]);
}

function Watch({app}:{app:AppModel}) {
  const {nodes,activeNodeId:active,activeRegionId:region,merging,workspace} = app;
  const {pad,mapNotice} = app.intentEngine;
  useListening(app);
  const spot = (id:string) => at(app.actions.spaces.owners.get(id) ?? id);

  // 图谱收起、换成别的页或被图解盖住时，它就回来。
  const drawn = app.panel === 'graph' && !!app.activeRegion && !app.dock.selected;
  const {left,right} = app.sides.folded;
  useLayoutEffect(()=>{
    const look = () => show(drawn && (app.graphFull || shows(app,'right')),shows(app,'left'));
    look();
    window.addEventListener('resize',look);
    return ()=>window.removeEventListener('resize',look);
  },[drawn,right,left,app.graphFull,app.drawer]);

  useLayoutEffect(()=>{
    if (!active) return follow(HOME);
    // 从左栏或别处打开了等着的节点，也算看过。
    if (waiting().includes(at(active))) choose(at(active));
    else follow(nodes[active] ? spot(active) : HOME);
  },[active,region]);

  // 开始写字，注意力就回到对话上。
  const draft = useStore(app.composer.drafts, texts => active ? texts[active] ?? '' : '');
  const writing = useRef({active,draft});
  useEffect(()=>{
    const before = writing.current;
    writing.current = {active,draft};
    if (before.active === active && before.draft !== draft) goHome();
  },[active,draft]);

  const first = pad?.rows[0]?.id;
  useLayoutEffect(()=>placeBranch(first ? at('intent-'+first) : 'branch'),[first]);
  useArrival('branch',mapNotice,()=>shows(app,'right'));
  useArrival('idea',app.inspiration.offer?.id,()=>shows(app,'left'));

  // 图谱里新长出来的虚节点。首次打开区域只记下现状。
  const known = useRef<{region:string; nodes:typeof nodes}>();
  useLayoutEffect(()=>{
    const before = known.current;
    known.current = region && !workspace.nodesLoading ? {region,nodes} : undefined;
    for (const place of waiting()) {
      if (place.startsWith('node:') && !nodes[place.slice(5)]?.virtual) forget(place);
    }
    if (!region || before?.region !== region || before.nodes === nodes || !Object.keys(before.nodes).length) return;
    if (workspace.nodesLoading || shows(app,'right')) return;
    // 同时长出来的算一批，正打开着其中一个就不用等了。
    const added = Object.values(nodes).filter(n=>n.regionId === region && n.virtual && !before.nodes[n.id]);
    if (!added.some(n=>n.id === active)) wait(...added.map(n=>at(n.id)));
  },[region,nodes,workspace.nodesLoading]);

  // 从列表、自由区或胶囊栏拎起来。星图内的拖动由画布自己告诉它。
  const held = app.drag.held?.phase === 'held' || !!app.actions.drag.held;
  useLayoutEffect(()=>{
    if (!held) return;
    visit('carry',{place:'hand',look:'@drop',quick:true,act:'gasp'});
    return ()=>leave('carry');
  },[held]);

  // 两个节点融成一个：写的时候守着，写成了高兴一下。
  const born = merging.writingId, last = useRef<string>();
  useLayoutEffect(()=>{
    const done = last.current;
    last.current = born ?? undefined;
    if (born) visit('merge',{place:at(born),stage:'working'});
    else if (done) {
      if (nodes[done]?.mergeId) visit('merge',{place:at(done),act:'joy'},3600);
      else leave('merge');
    }
  },[born]);
  const pair = useRef<string[]>();
  useLayoutEffect(()=>{
    if (merging.extending) { pair.current = merging.extending.map(n=>n.id); return; }
    const from = pair.current, node = active ? nodes[active] : undefined;
    if (!from || !node || from.includes(node.id)) return;
    pair.current = undefined;
    if (node.sources.some(s=>from.includes(s.sourceId))) visit('merge',{place:spot(node.id),act:'joy'},3600);
  },[merging.extending,active]);

  return null;
}

/** 从现有状态推断它该去哪，不改业务数据。没唤醒时整块不运行。悬浮后不再走动，仍听着用户说话，收回时重新认路。 */
export function CompanionWatch({app}:{app:AppModel}) {
  const {awake,pinned} = useCompanion(useShallow(({awake,pinned})=>({awake,pinned})));
  return awake ? <Watch key={String(pinned)} app={app}/> : null;
}
