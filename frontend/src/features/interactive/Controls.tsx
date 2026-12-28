import { memo, useLayoutEffect, useRef } from 'react';
import type { FigureSpec, Params, View } from './contract';
import type { Player, Playback } from './player';
import { bindTimeline } from './timeline';
import { bindParameters } from './parameters';
import { useEvent } from '../../shared/useEvent';

export const Parameters = memo(function Parameters({ spec, player, params, view, disabled }: {
  spec: FigureSpec; player?: Player; params: Params; view: View; disabled: boolean;
}) {
  const group=useRef<HTMLFieldSetElement>(null);
  const tools=useRef<HTMLDivElement>(null);
  const fields=useRef<ReturnType<typeof bindParameters>>();
  const current=useEvent(()=>player);
  useLayoutEffect(()=>{
    fields.current=bindParameters(group.current!,tools.current,spec,current);
    return ()=>{fields.current=undefined;};
  },[spec,current]);
  useLayoutEffect(()=>{fields.current?.(params,view,disabled);},[spec,params,view,disabled]);
  return <>
    {spec.kind==='scene' && <div className="scene-tools" ref={tools} />}
    <fieldset ref={group} className="figure-options" />
  </>;
});

export const Timeline = memo(function Timeline({ player, value, full, expand, disabled, spec }: {
  player?:Player; value:Playback; full:boolean; expand:()=>void; disabled:boolean; spec:FigureSpec;
}) {
  const line=useRef<HTMLDivElement>(null);
  const controls=useRef<ReturnType<typeof bindTimeline>>();
  const getPlayer=useEvent(()=>player), toggle=useEvent(expand);
  useLayoutEffect(()=>{
    controls.current=bindTimeline(line.current!,getPlayer,toggle);
    return ()=>{controls.current=undefined;};
  },[getPlayer,toggle]);
  useLayoutEffect(()=>{controls.current?.size(full);},[full]);
  useLayoutEffect(()=>{
    if (!player) return;
    player.position=controls.current?.position;
    return ()=>{player.position=undefined;};
  },[player]);
  useLayoutEffect(()=>{controls.current?.update(spec,value,disabled);},[spec,value,disabled]);
  return <div className="figure-timeline" ref={line} />;
});
