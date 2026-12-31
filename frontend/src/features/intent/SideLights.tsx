import { useLayoutEffect, useRef, useState } from 'react';
import type { AppModel } from '../../app/useApp';
import { lightStyle, useLights, type Edge, type Light } from './lights';
import './sideLights.css';
import { sidebarHidden, windowHidden } from '../../shared/shell';
import { useLamp } from '../companion/signals';

export function EdgeGlow({ side, light }: { side:Edge; light:Light }) {
  return <span aria-hidden="true" className="suggestion-light" data-edge={side}
    data-motion={light.motion} style={lightStyle(light)}><i/><b/><em/></span>;
}

/** 按到达批次提醒。折叠、切回节点和流式标题更新不能把同一建议再播一遍。 */
export function SideLights({ app }: { app:AppModel }) {
  const {activeRegionId:region, activeNodeId:node, nodes, workspace, inspiration, intentEngine} = app;
  const lights = useLights();
  const seen = useRef(new Set<string>());
  const previous = useRef<{region:string; nodes:typeof nodes}>();
  const [lit, setLit] = useState<Partial<Record<Edge,{ id:string; light:Light }>>>({});
  const timers = useRef<Partial<Record<Edge,number>>>({});
  const left = inspiration.offer?.id;
  const right = intentEngine.mapNotice;
  const blocked = !!(app.settingsOpen || app.replay || app.graphFull || app.drawer || app.search || app.drag.held);
  const folded = app.sides.folded;
  useLayoutEffect(() => {
    setLit({});
    return () => {
      Object.values(timers.current).forEach(clearTimeout);
      timers.current = {};
    };
  }, [node,region,blocked]);
  useLayoutEffect(() => {
    if (!lit.left && !lit.right) return;
    const stopVisible = () => {
      for (const side of ['left','right'] as const) {
        if (!lit[side] || sidebarHidden(side)) continue;
        window.clearTimeout(timers.current[side]);
        setLit(old => ({...old,[side]:undefined}));
      }
    };
    stopVisible();
    window.addEventListener('resize',stopVisible);
    return () => window.removeEventListener('resize',stopVisible);
  },[lit,folded.left,folded.right]);
  // 和首条可展示的变动一起绘制，不能等标题动画或整批预测结束。
  useLayoutEffect(() => {
    function notify(side:Edge, key?:string) {
      const id = side + '/' + key;
      if (!key || seen.current.has(id)) return;
      seen.current.add(id);
      if (seen.current.size > 160) seen.current.delete(seen.current.values().next().value!);
      const light = lights[side];
      if (blocked || !light.enabled || windowHidden() || !sidebarHidden(side)) return;
      window.clearTimeout(timers.current[side]);
      setLit(old => ({...old,[side]:{id,light}}));
      timers.current[side] = window.setTimeout(() => {
        setLit(old => old[side]?.id === id ? {...old,[side]:undefined} : old);
      },light.ms);
    }
    // 采用向上归纳时新增的同级候选在两栏都有。首次打开区域只建立参照。
    const before = previous.current;
    if (!region || workspace.nodesLoading) previous.current = undefined;
    else if (before?.nodes !== nodes || before.region !== region) {
      previous.current = {region,nodes};
      if (before?.region === region && Object.keys(before.nodes).length) {
        const added = Object.values(nodes).find(n=>n.regionId===region && n.virtual && !before.nodes[n.id]);
        if (added) { notify('left',added.id); notify('right',added.id); }
      }
    }
    notify('left',left);
    notify('right',right);
  }, [region,nodes,workspace.nodesLoading,blocked,lights,left,right]);
  useLamp('left','left',blocked ? undefined : lit.left?.light, lit.left?.id);
  useLamp('right','right',blocked ? undefined : lit.right?.light, lit.right?.id);
  if (blocked) return null;
  return <>{(['left','right'] as const).map(side => {
    const flash = lit[side];
    return flash && <EdgeGlow key={flash.id} side={side} light={flash.light}/>;
  })}</>;
}
