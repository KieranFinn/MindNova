import type { Body, Scalar } from '../contract.ts';
import type { Equations, Vec } from './math.ts';
import { clamp, cross, length, lerp, minus, unit, type Basis } from './space.ts';

function interpolate(points: Vec[],closed: boolean): Vec[] {
  const total=points.length, spans=closed?total:total-1;
  const steps=clamp(Math.round(100/spans),3,24);
  const at=(i: number) => points[closed?(i+total)%total:clamp(i,0,total-1)];
  const out: Vec[]=[points[0]];
  for (let i=0;i<spans;i++) {
    const a=at(i-1),b=at(i),c=at(i+1),d=at(i+2);
    for (let j=1;j<=steps;j++) {
      const t=j/steps;
      const val=(k:number)=>b[k]+.5*t*(c[k]-a[k]+t*(2*a[k]-5*b[k]+4*c[k]-d[k]+t*(3*(b[k]-c[k])+d[k]-a[k])));
      out.push([val(0),val(1),val(2)]);
    }
  }
  return out;
}

export class Route {
  readonly points: Vec[];
  private arc: number[]=[0];
  readonly total: number;
  constructor(eq: Equations,body: Body,small: boolean) {
    let nodes: Vec[];
    if (body.curve) {
      const count=small?42:96;
      nodes=Array.from({length:count+1},(_,i)=>{ eq.sample(i/count);return eq.vec(body.curve!); });
    } else {
      nodes=body.path!.map(p=>eq.vec(p));
      if (body.closed && nodes.length>2 && length(minus(nodes[0],nodes[nodes.length-1]))<1e-7) nodes.pop();
      if (body.smooth && nodes.length>2) nodes=interpolate(nodes,!!body.closed);
      else if (typeof body.radius==='string' && nodes.length===2 && !body.closed) {
        const [a,b]=nodes; nodes=Array.from({length:33},(_,i)=>lerp(a,b,i/32));
      }
    }
    if(body.closed && length(minus(nodes[0],nodes[nodes.length-1]))>1e-7) nodes.push(nodes[0]);
    this.points=[nodes[0]];
    let total=0;
    for(let j=1;j<nodes.length;j++) {
      const prev=this.points[this.points.length-1],d=length(minus(nodes[j],prev));
      if (d<1e-7) continue;
      total+=d;
      this.points.push(nodes[j]);this.arc.push(total);
    }
    this.total=total;
    if (total===0) this.points.push(nodes[0]);
  }

  /** 按弧长匀速前进。控制点密度不改变运动速度。 */
  at(fraction: number): Vec {
    if(!this.total)return this.points[0];
    const s=(fraction-Math.floor(fraction))*this.total;
    let lo=0,hi=this.arc.length-1;
    while (hi-lo>1) {
      const mid=(lo+hi)>>>1;
      if (this.arc[mid]>s) hi=mid;else lo=mid;
    }
    return lerp(this.points[lo],this.points[hi],(s-this.arc[lo])/(this.arc[hi]-this.arc[lo]));
  }
  basis(fraction: number,closed: boolean): Basis {
    const t=fraction-Math.floor(fraction);
    const a=this.at(closed?t-.001:Math.max(0,t-.001)), b=this.at(closed?t+.001:Math.min(.99999999,t+.001));
    const z=unit(minus(b,a));
    const x=unit(cross(Math.abs(z[2])<.97?[0,0,1]:[0,1,0],z));
    return {x,y:cross(z,x),z,o:this.at(t)};
  }
  /** 末段很短的曲线也为箭头留出真实长度。 */
  shape(arrow: boolean,r: number): Vec[] {
    if (!arrow || this.points.length<3 || this.total<=0) return this.points;
    const head=Math.min(r*6,this.total*.48);
    const limit=this.total-head, end=this.points[this.points.length-1];
    const index=this.arc.findIndex(s=>s>=limit);
    return this.points.slice(0,index).concat([this.at(limit/this.total),end]);
  }
}
export function geometryInputs(obj: Body): Scalar[] {
  if (obj.surface) return obj.surface;
  return [...(obj.curve ?? obj.path?.flat() ?? []),obj.radius??0];
}
