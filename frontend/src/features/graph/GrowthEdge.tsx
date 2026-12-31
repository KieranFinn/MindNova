import { useId, useLayoutEffect, useRef, type ReactElement } from 'react';
import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react';
import { calm } from '../../shared/motion';
import { travel, type Growth } from './growth';
import { NODE_SIZE } from './layout';
import type { StarPlane } from './starLayout';

/** 遮罩只控制已走过的长度，下面仍用原来的实线、虚线、箭头与命中区域。 */
function Trace({ path, plan, reverse, children }: {
  path:string; plan:Growth; reverse:boolean; children:ReactElement;
}) {
  const mask = useId().replace(/:/g,'');
  const line = useRef<SVGPathElement>(null);
  const trail = useRef<SVGPathElement>(null);
  const tip = useRef<SVGGElement>(null);
  const visible = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const reveal = line.current!, tail = trail.current!, light = tip.current!, content = visible.current!;
    let id = 0;
    const distance = reveal.getTotalLength();
    const box = reveal.getBBox();
    const bounds = {x:box.x-14,y:box.y-14,width:box.width+28,height:box.height+28};
    for (const [key,value] of Object.entries(bounds)) reveal.parentElement?.setAttribute(key,String(value));
    const paint = () => {
      const { progress,trace,dot } = travel(plan,performance.now());
      if (calm() || !distance || progress === 1 && dot <= .001) {
        content.removeAttribute('mask');
        tail.style.opacity = light.style.opacity = '0';
        return;
      }
      const size = progress*distance;
      const segment = Math.min(size,.23*distance);
      const point = reverse ? distance-size : size;
      // 使用用户坐标，水平和垂直段也能可靠遮罩。路径在父节点让位时会随布局一同变化。
      reveal.setAttribute('stroke-dasharray',size+' '+(2*distance));
      reveal.setAttribute('stroke-dashoffset',String(reverse ? -point : 0));
      tail.setAttribute('stroke-dasharray',segment+' '+(2*distance));
      tail.setAttribute('stroke-dashoffset',String(reverse ? -point : segment-size));
      tail.style.opacity = String(size ? trace : 0);
      const p = reveal.getPointAtLength(point);
      light.setAttribute('transform','translate('+p.x+' '+p.y+')');
      light.style.opacity = String(dot);
      id = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(id);
  },[plan,path,reverse]);
  const name = 'grow-'+mask;
  return <>
    <defs>
      <mask id={name} maskUnits="userSpaceOnUse" style={{maskType:'alpha'}}>
        <path ref={line} d={path} fill="none" stroke="currentColor" strokeWidth={16} strokeDasharray="0 100000" />
      </mask>
    </defs>
    <g ref={visible} mask={'url(#'+name+')'}>{children}</g>
    <path ref={trail} d={path} className="growth-tail" opacity={0}/>
    <g ref={tip} className="growth-tip" opacity={0}>
      <circle r={11} opacity={.09}/><circle r={6.5} opacity={.22}/><circle r={3.1}/><circle r={1.45}/>
    </g>
  </>;
}

export function GrowthEdge({ path, data, children }: { path:string; data:EdgeProps['data']; children:ReactElement }) {
  const plan = data?.growth as Growth | undefined;
  if (!plan?.line) return children;
  return <Trace path={path} plan={plan} reverse={!!data?.reverse}>{children}</Trace>;
}

/** 聚焦轴与普通连线共用同一条曲线。卡片展开不改变锚点。 */
export function starSegment(x:number,y:number,u:number,v:number,plane:StarPlane) {
  const dx=u-x,dy=v-y;
  if(plane==='orbit'){
    const d=Math.hypot(dx,dy)||1, bend=Math.min(.075,11/d);
    return 'C'+[x+dx*.35-dy*bend,y+dy*.35+dx*bend,u-dx*.35-dy*bend,v-dy*.35+dx*bend,u,v].join(' ');
  }
  if(plane==='down')return 'C'+[x,y+dy*.55,u,v-dy*.44,u,v].join(' ');
  const steep=Math.abs(dy)>Math.abs(dx)*1.65;
  return 'C'+(steep?[x+dx*.46,y+dy*.23,u-dx*.13,v-dy*.56,u,v]:[x+dx*.55,y,u-dx*.44,v,u,v]).join(' ');
}

export function StarEdge({id, sourceX:x, sourceY, targetX:u, targetY, type, data}:EdgeProps) {
  const y=sourceY-NODE_SIZE.height/2, v=targetY+NODE_SIZE.height/2;
  const path='M'+x+' '+y+starSegment(x,y,u,v,type==='orbit'||type==='down'?type:'tree');
  return <GrowthEdge path={path} data={data}>
    <BaseEdge id={id} path={path} interactionWidth={0} />
  </GrowthEdge>;
}

export function CurveEdge(props:EdgeProps) {
  // 两张卡片叠在一起时，反向弯曲会在卡片上下露出两个短线头。逐渐收平曲线，仍连接原来的两个端点。
  const { sourceX, sourceY, targetX, targetY } = props;
  const distance = Math.max(Math.abs(targetX - sourceX) / NODE_SIZE.width,
    Math.abs(targetY + NODE_SIZE.height - sourceY) / NODE_SIZE.height);
  const [path] = getBezierPath(distance < 1 ? { ...props, curvature: .25 * Math.max(0, 2 * distance - 1) } : props);
  return <GrowthEdge path={path} data={props.data}>
    <BaseEdge id={props.id} path={path} style={props.style} />
  </GrowthEdge>;
}
