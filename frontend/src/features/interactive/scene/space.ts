import type { Vec } from './math.ts';
import { sceneOriginY } from '../cameraMotion.ts';
import { clamp } from '../scalar.ts';
import type { Frame, View } from '../contract.ts';

export { clamp, tau } from '../scalar.ts';
export const radians = Math.PI/180;
export const zero: Vec = [0,0,0];
export const one: Vec = [1,1,1];
export const plus = (a: Vec,b: Vec): Vec => [a[0]+b[0],a[1]+b[1],a[2]+b[2]];
export const minus = (a: Vec,b: Vec): Vec => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
export const mul = (a: Vec,t: number): Vec => [a[0]*t,a[1]*t,a[2]*t];
export const dot = (a: Vec,b: Vec) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross = (a: Vec,b: Vec): Vec => [
  a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0],
];
export const length = (a: Vec) => Math.sqrt(dot(a,a));
export const unit = (a: Vec): Vec => mul(a,1/(length(a)||1));
export const lerp = (a: Vec,b: Vec,t: number): Vec =>
  [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];

/** 仿射变换的三个基向量与原点。部件可继承父组的完整坐标系，包括非均匀缩放。 */
export type Basis = { x: Vec; y: Vec; z: Vec; o: Vec };
export const identity: Basis = {x:[1,0,0],y:[0,1,0],z:[0,0,1],o:zero};
export function vector(m: Basis, v: Vec): Vec {
  const {x,y,z}=m, [a,b,c]=v;
  return [x[0]*a+y[0]*b+z[0]*c,x[1]*a+y[1]*b+z[1]*c,x[2]*a+y[2]*b+z[2]*c];
}
export const point = (m: Basis,v: Vec) => plus(m.o,vector(m,v));
export function compose(a: Basis,b: Basis): Basis {
  return {x:vector(a,b.x), y:vector(a,b.y), z:vector(a,b.z), o:point(a,b.o)};
}
export function stretch(m: Basis,size: Vec): Basis {
  return {x:mul(m.x,size[0]),y:mul(m.y,size[1]),z:mul(m.z,size[2]),o:m.o};
}
export function pose(pos: Vec,angles: Vec,size: Vec,pivot: Vec): Basis {
  const [rx,ry,rz] = angles;
  if (rx===0 && ry===0 && rz===0 && size[0]===1 && size[1]===1 && size[2]===1)
    return {x:identity.x,y:identity.y,z:identity.z,o:pos};
  const a=Math.cos(rx*radians),b=Math.sin(rx*radians),c=Math.cos(ry*radians);
  const d=Math.sin(ry*radians),e=Math.cos(rz*radians),f=Math.sin(rz*radians);
  const m=stretch({x:[e*c,f*c,-d], y:[e*d*b-f*a,f*d*b+e*a,c*b], z:[e*d*a+f*b,f*d*a-e*b,c*a],o:pos},size);
  if (pivot[0] || pivot[1] || pivot[2]) m.o = plus(pos,minus(pivot,vector(m,pivot)));
  return m;
}
export type Bounds = { center: Vec; half: Vec };
export class Extent {
  private lo: Vec = [Infinity,Infinity,Infinity];
  private hi: Vec = [-Infinity,-Infinity,-Infinity];
  add(v: Vec,half: Vec=zero) {
    for (let j=0;j<3;j++) {
      if (!Number.isFinite(v[j]+half[j]) || Math.abs(v[j])+Math.abs(half[j]) > 1e6) throw Error('结构超出可显示范围');
      this.lo[j]=Math.min(this.lo[j],v[j]-half[j]); this.hi[j]=Math.max(this.hi[j],v[j]+half[j]);
    }
  }
  get(): Bounds {
    if (!Number.isFinite(this.hi[0])) return {center:zero,half:one};
    return {center:mul(plus(this.lo,this.hi),.5),half:mul(minus(this.hi,this.lo),.5)};
  }
}
function halfExtent(m: Basis,b: Bounds,j:number) {
  const {x,y,z}=m, [u,v,w]=b.half;
  return Math.abs(x[j]*u)+Math.abs(y[j]*v)+Math.abs(z[j]*w);
}
export function bounds(m: Basis,b: Bounds): Bounds {
  return {center:point(m,b.center),half:[halfExtent(m,b,0),halfExtent(m,b,1),halfExtent(m,b,2)]};
}

export type Projection = {x: number; y: number; z: number};
export type Camera = {
  matrix: Basis; center: Vec; scale: number; depth: number; perspective: number;
  project: (p: Vec) => Projection; width: number; height: number; halfWidth: number;
};

export function rotation(view: View, preset: [number,number]): Basis {
  const y=view.yaw+preset[0]*radians, p=view.pitch+preset[1]*radians;
  const c=Math.cos(y),s=Math.sin(y),a=Math.cos(p),b=Math.sin(p);
  return { x:[c,s*b,-s*a], y:[0,a,b], z:[s,-c*b,c*a],o:zero };
}
export function camera(frame: Pick<Frame,'width'|'height'|'view'>,preset: [number,number],fit: Bounds,reference: Vec): Camera {
  const {width,height,view} = frame;
  const matrix=rotation(view,preset);
  matrix.o=mul(vector(matrix,fit.center),-1);
  const radius=Math.max(.001,length(fit.half));
  const gap=view.labels !== 0 ? clamp(width*.155,40,134) : 16;
  const w=Math.max(width*.58,width-2*gap),h=height-(height>300?62:38);
  const scale=.938*view.zoom*Math.min(w/Math.max(reference[0]*2,.25*radius),
    h/Math.max(reference[1]*2,.30*radius), Math.min(width,height)*1.74/radius);
  const center: Vec=[width*(.5+view.x),height*(sceneOriginY+view.y),0];
  const depth=.205/radius, perspective=.088/radius;
  const project=(v: Vec) => {
    const r=scale/Math.max(.45,1-v[2]*perspective);
    return {x:center[0]+v[0]*r,y:center[1]-v[1]*r,z:v[2]};
  };
  return {matrix,center,scale,depth,perspective,project,width,height,halfWidth:scale*halfExtent(matrix,fit,0)};
}
