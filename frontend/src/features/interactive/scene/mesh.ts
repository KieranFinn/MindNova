import type { Form } from '../contract.ts';
import type { Vec } from './math.ts';
import { cross, dot, Extent, length, minus, mul, plus, tau, unit, zero, type Bounds } from './space.ts';

export type Mesh = {
  vertices: Float32Array; indices: Uint32Array; box: Bounds; stamp: number;
};
export function mesh(): Mesh {
  return {vertices:new Float32Array(0),indices:new Uint32Array(0),box:{center:zero,half:zero},stamp:0};
}
function allocate(dst: Mesh,vertices: number,triangles: number) {
  if (dst.vertices.length !== vertices*6) dst.vertices=new Float32Array(vertices*6);
  if (dst.indices.length !== triangles*3) dst.indices=new Uint32Array(triangles*3);
  dst.stamp++;
}
function vertex(dst: Mesh,i: number,p: Vec,n: Vec) {
  dst.vertices.set(p,6*i); dst.vertices.set(n,6*i+3);
}
function tile(dst: Mesh,u: number,v: number,base=0,offset=0) {
  let k=offset;
  const width=u+1, d=dst.indices;
  for(let j=0;j<v;j++) for(let i=0;i<u;i++) {
    const a=base+j*width+i;
    d[k++]=a; d[k++]=a+1; d[k++]=a+width+1;
    d[k++]=a; d[k++]=a+width+1; d[k++]=a+width;
  }
}
function sphere(segments: number) {
  const dst=mesh(), rings=segments/2;
  allocate(dst,(segments+1)*(rings+1),segments*rings*2);
  for(let y=0;y<=rings;y++) {
    const theta=Math.PI*(y/rings-.5), r=Math.cos(theta), h=Math.sin(theta);
    for(let x=0;x<=segments;x++) {
      const a=tau*x/segments,n: Vec=[r*Math.cos(a),r*Math.sin(a),h];
      vertex(dst,y*(segments+1)+x,mul(n,.5),n);
    }
  }
  tile(dst,segments,rings);
  dst.box={center:zero,half:[.5,.5,.5]};
  return dst;
}
function box() {
  // 将每个面的边缘投射到圆角上，保留大片平整表面。
  const r=.052,s=.5-r,grid=[-.5,-s-r*.4,-s,s,s+r*.4,.5],w=grid.length;
  const dst=mesh(); allocate(dst,6*w*w,12*(w-1)*(w-1));
  for(let side=0;side<6;side++) {
    const axis=side%3, sign=side>=3?-1:1;
    for(let i=0;i<w;i++) for(let j=0;j<w;j++) {
      const p: Vec=[0,0,0]; p[axis]=sign*.5; p[(axis+1)%3]=grid[j]*sign; p[(axis+2)%3]=grid[i];
      const core=p.map(x=>Math.max(-s,Math.min(s,x))) as Vec;
      const n=unit(minus(p,core));
      vertex(dst,side*w*w+i*w+j,plus(core,mul(n,r)),n);
    }
    tile(dst,w-1,w-1,side*w*w,side*6*(w-1)*(w-1));
  }
  dst.box={center:zero,half:[.5,.5,.5]}; return dst;
}
type Profile = [number,number,number,number];
/** 旋转截面，每个结点携带独立法向，可同时表现硬边、倒角和连续曲面。 */
function revolve(profile: Profile[],segments: number) {
  const dst=mesh(), w=segments+1, h=profile.length, extent=new Extent();
  allocate(dst,w*h,2*segments*(h-1));
  for(let i=0;i<h;i++) {
    const [r,z,n,b]=profile[i];
    for(let k=0;k<=segments;k++) {
      const a=k/segments*tau,c=Math.cos(a),s=Math.sin(a);
      const v: Vec=[r*c,r*s,z]; extent.add(v); vertex(dst,i*w+k,v,[n*c,n*s,b]);
    }
  }
  tile(dst,segments,h-1);dst.box=extent.get();
  return dst;
}

export function primitive(type: Form,thickness: number,small: boolean): Mesh {
  if (type==='box') return box();
  if (type==='sphere') return sphere(small?14:36);
  if (type==='cylinder') return revolve([[0,-.5,0,-1],[.478,-.5,0,-1],[.495,-.494,.71,-.71],
    [.5,-.478,1,0],[.5,.478,1,0],[.495,.494,.71,.71],[.478,.5,0,1],[0,.5,0,1]],small?18:52);
  if (type==='cone') return revolve([[0,-.5,0,-1],[.5,-.5,0,-1],[.5,-.5,.8944,.4472],[0,.5,.8944,.4472]],small?18:44);
  if (type==='torus') {
    const profile: Profile[]=[], seg=small?9:20, r=Math.min(.249,thickness/2);
    for(let k=0;k<=seg;k++) {
      const a=tau*k/seg,c=Math.cos(a),s=Math.sin(a);
      profile.push([.5-r+r*c,r*s,c,s]);
    }
    return revolve(profile,small?32:76);
  }
  throw Error('几何描述缺少采样数据');
}

export function surface(dst: Mesh,at: (u:number,v:number)=>Vec,small: boolean) {
  const w=small?15:33,h=small?11:23;
  const points: Vec[]=[], extent=new Extent();
  for(let i=0;i<h;i++) for(let j=0;j<w;j++) {
    const p=at(j/(w-1),i/(h-1)); extent.add(p);points.push(p);
  }
  allocate(dst,w*h,(w-1)*(h-1)*2);
  const seamX=length(minus(points[0],points[w-1]))<1e-5 && length(minus(points[w*3],points[4*w-1]))<1e-5;
  const seamY=length(minus(points[0],points[w*(h-1)]))<1e-5 && length(minus(points[3],points[w*(h-1)+3]))<1e-5;
  for(let i=0;i<h;i++) for(let j=0;j<w;j++) {
    const k=i*w+j;
    const p=points[k],a=points[i*w+(j?j-1:seamX?w-2:0)],b=points[i*w+(j+1<w?j+1:seamX?1:w-1)];
    const l=points[j+w*(i?i-1:seamY?h-2:0)],r=points[j+w*(i+1<h?i+1:seamY?1:h-1)];
    const n=cross(minus(b,a),minus(r,l));
    vertex(dst,k,p,length(n)>1e-9?unit(n):unit(p));
  }
  tile(dst,w-1,h-1); dst.box=extent.get();
}

/** 沿三维折线平行移动截面。管壁、方向锥和变半径管共享真实三角网格。 */
export function sweep(dst: Mesh,line: Vec[],radius: (u:number)=>number,loop: boolean,arrow: boolean,sides: number) {
  const extent=new Extent(),last=line.length-1;
  const rings: {p:Vec; u:Vec; v:Vec; r:number; end?:Vec}[]=[];
  let u: Vec=zero;
  const initial=minus(line[1],line[0]),final=minus(line[last],line[last-1]);
  for(let i=0;i<=last;i++) {
    const p=line[i],left=i?line[i-1]:loop?line[last-1]:p,right=i<last?line[i+1]:loop?line[1]:p;
    let tangent=unit(minus(right,left));
    if(length(tangent)<.001) tangent=unit(minus(right,p));
    if(length(tangent)<.001) tangent=[0,0,1];
    if(i) u=minus(u,mul(tangent,dot(u,tangent)));
    if(length(u)<.001)u=cross(tangent,Math.abs(tangent[2])>.88?[0,1,0]:[0,0,1]);
    u=unit(u);
    const v=unit(cross(tangent,u));
    const r=Math.max(.00001,Math.abs(radius(i/last)));
    if (!loop && i===0) {
      const end=mul(unit(initial),-1);
      rings.push({p,u,v,r:0,end},{p,u,v,r,end});
    }
    if (arrow && i===last) {
      const h=Math.min(5*r,length(final)*.85);
      const start=minus(p,mul(unit(final),h));
      rings.push({p:start,u,v,r},{p:start,u,v,r:r*2.5,end:mul(unit(final),-1)},
        {p:start,u,v,r:r*2.5},{p,u,v,r:0});
    } else {
      rings.push({p,u,v,r});
      if (!loop && i===last) {
        const end=unit(final); rings.push({p,u,v,r,end},{p,u,v,r:0,end});
      }
    }
  }
  if(loop)rings[rings.length-1]=rings[0];
  allocate(dst,rings.length*(sides+1),(rings.length-1)*sides*2);
  rings.forEach(({p,u,v,r,end},i)=>{
    for(let j=0;j<=sides;j++) {
      const a=tau*j/sides,n=plus(mul(u,Math.cos(a)),mul(v,Math.sin(a)));
      const pt=plus(p,mul(n,r));extent.add(pt);
      vertex(dst,i*(sides+1)+j,pt,end??n);
    }
  });
  tile(dst,sides,rings.length-1); dst.box=extent.get();
}
