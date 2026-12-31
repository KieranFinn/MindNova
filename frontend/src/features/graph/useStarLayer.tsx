import { useCallback, useMemo, useState } from 'react';
import { ViewportPortal } from '@xyflow/react';
import { calm } from '../../shared/motion';
import { NONE, type GraphViewProps } from './graphViewConfig';
import { starSegment } from './GrowthEdge';
import { ancestorPath, NODE_SIZE, type Point } from './layout';
import { starLabels } from './starLayout';

type Inputs = Pick<GraphViewProps, 'nodes' | 'star' | 'activeNodeId'> &
  { placed: ReadonlyMap<string, Point>; growth: ReadonlyMap<string, unknown> };

/** 悬停与选中只改变路径和标签。只有稳定布局可以记录视角。 */
export function useStarLayer({ star, nodes, activeNodeId, placed, growth }: Inputs) {
  const stars=star?.map, prefs=star?.prefs;
  const [hover,point]=useState<string>();
  const preview=star && (star.preview || hover);
  const highlight=preview && nodes[preview] ? preview : undefined;
  const route = useCallback((id:string|null) => {
    const steps = ancestorPath(nodes, id);
    // 走到融合长出来的节点，两个来源也算走过
    const joined = steps.flatMap((node) => node.sources.filter((source) => source.kind === 'merge').map((source) => source.sourceId));
    return new Set([...steps.map((node) => node.id), ...joined]);
  }, [nodes]);
  const selectedPath=useMemo(()=>route(activeNodeId),[route,activeNodeId]);
  const path=useMemo(()=>highlight ? route(highlight) : prefs?.axis===false ? NONE : selectedPath,
    [highlight,route,prefs?.axis,selectedPath]);
  const visuals=useMemo(()=>stars&&prefs&&starLabels(stars,nodes,activeNodeId,selectedPath,prefs),
    [stars,prefs,nodes,activeNodeId,selectedPath]);

  const head=highlight??activeNodeId;
  const trail=useMemo(()=>{
    if(!stars || !prefs || !head || (!prefs.axis&&!highlight) || calm() || growth.has(head))return;
    const chain=ancestorPath(nodes,head);
    if(chain.length<2)return;
    let d='',x=0,y=0;
    for(const n of chain){
      const p=placed.get(n.id);
      if(!p)return;
      const u=p.x+NODE_SIZE.width/2,v=p.y+NODE_SIZE.height/2;
      d+=d?starSegment(x,y,u,v,stars.plane):'M'+u+' '+v;
      x=u;y=v;
    }
    return d;
  },[nodes,prefs,head,highlight,placed,growth,stars]);

  const overlay = trail && <ViewportPortal>
    <svg className="star-trail" aria-hidden="true" key={head} width="1" height="1">
      <path d={trail} pathLength="1" />
      {!highlight&&<circle r="2">
        <animateMotion path={trail} dur="6s" repeatCount="indefinite" calcMode="linear" keyPoints="0;1;1" keyTimes="0;.65;1"/>
      </circle>}
    </svg>
  </ViewportPortal>;
  return { path, highlight, visuals, point, overlay };
}
