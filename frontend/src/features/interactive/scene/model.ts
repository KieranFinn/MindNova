import type { Body, Model, Palette, Params, Scalar } from '../contract.ts';
import { inputSeries } from '../machine.ts';
import { coating } from './appearance.ts';
import { Equations, type Vec } from './math.ts';
import { mesh, primitive, surface, sweep, type Mesh } from './mesh.ts';
import { geometryInputs, Route } from './path.ts';
import {
  bounds, clamp, compose, Extent, identity, length, mul, one, pose, rotation, stretch, type Basis, type Bounds,
} from './space.ts';

type Paint = { color: Vec; material: number };
export type Instance = Paint & { body: number; matrix: Basis; mesh: Mesh; opacity: number };
type Cached = { mesh: Mesh; route?: Route; phase?: number; params: number[]; count?: number; used: number };
type Part = {
  source: Body; paint: Paint; highlights: Paint; parent: number; changing: boolean;
  variable: boolean; count: boolean; controls: string[]; variants: Map<number,Cached>; sampled: boolean; rotating: boolean;
};

function dependencies(data: Model,inputs: Scalar[]) {
  const symbols = new Set<string>();
  const scan = (key:Scalar) => {
    if (typeof key!=='string') return;
    for(const op of data.programs[key]) if(typeof op==='string' && op[0]==='$') {
      const name=op.slice(1);
      if (symbols.has(name))continue;
      symbols.add(name);
      if(Object.prototype.hasOwnProperty.call(data.vars,name)) scan(data.vars[name]);
    }
  };
  inputs.forEach(scan); return symbols;
}
function configure(spec: Model,source: Body): Part {
  const deps=dependencies(spec,geometryInputs(source));
  const material=source.material==='metal'?1:source.material==='glow'?2:source.material==='glass'?3:0;
  return {
    source, parent:source.parent?spec.objects.findIndex(obj=>obj.id===source.parent):-1,
    paint:{color:one,material},highlights:{color:one,material:2},
    rotating:[...dependencies(spec,source.rot)].some(name=>name==='t'||name==='p'),
    changing:deps.has('t')||deps.has('p'), variable:deps.has('i'), count:deps.has('n'), variants:new Map(),
    controls:spec.controls.map(c=>c.key).filter(k=>deps.has(k)),
    sampled:!!(source.curve || source.path || source.surface),
  };
}

const fits = new WeakMap<Model,{fit:Bounds;reference:Vec}>();

/** 一幅图独立持有几何缓存。规则体共用顶点，变换不重建网格，采样曲面按依赖更新。 */
export class Assembly {
  private eq: Equations;
  private shapes = new Map<string, Mesh>();
  private parts: Part[];
  private coords: Basis[]=[];
  private opacity: number[]=[];
  private serial=0;
  private palette?: Palette;
  private last?: { time:number; items:Instance[]; params:Params };
  private inputs:number[]=[];
  readonly source: Model;
  private fitted?: Params;
  private responsive: boolean;
  fit: Bounds;
  reference: Vec;
  constructor(spec: Model) {
    this.eq=new Equations(spec);
    this.parts=spec.objects.map(obj=>configure(spec,obj));
    for (const part of this.parts) {
      if(part.parent>=0 && this.parts[part.parent].rotating)part.rotating=true;
      if(part.rotating)part.paint.material+=4;
    }
    this.source=spec;
    this.responsive=!!spec.logic?.series || spec.objects.some(obj=>typeof obj.count==='string');
    let initial=fits.get(spec);
    if (!initial) {
      const params=Object.fromEntries(spec.controls.map(c=>[c.key,c.initial]));
      initial=this.measure(params);
      fits.set(spec,initial);
    }
    this.fit=initial.fit;
    this.reference=initial.reference;
  }
  // 输入切换时先在本机试排；同一组输入的每一帧都共用边界，不跟着动画缩放。
  prepareInput(params:Params) {
    if(!this.responsive || params===this.fitted)return;
    const defaults=this.source.logic?.series, data=inputSeries(params);
    const original=this.source.controls.every(c=>params[c.key]===c.initial)
      && (!data || data===defaults || (data.length===defaults?.length && data.every((v,i)=>defaults[i]===v)));
    const next=original ? fits.get(this.source)! : this.measure(params);
    this.fit=next.fit;
    this.reference=next.reference;
    this.fitted=params;
  }
  private measure(params:Params) {
    const spec=this.source;
    const extent=new Extent(), seen=new Extent();
    const camera=rotation({x:0,y:0,pitch:0,yaw:0,zoom:1,selected:-1},spec.camera);
    for (const phase of [0,.083,.181,.257,.394,.527,.648,.754,.88,1]) {
      this.visit(spec.duration*phase,params,(idx,m,body,weight,n)=>{
        if(weight<=.002)return;
        const data=this.parts[idx];
        let local: Bounds;
        if (!data.sampled) local = this.primitive(body,n>12).box;
        else {
          const e=new Extent();
          let r=0;
          if (body.surface) {
            for(let a=0;a<=6;a++)for(let b=0;b<=4;b++) {this.eq.sample(a/6,b/4);e.add(this.eq.vec(body.surface));}
          } else {
            if(body.path) for(const p of body.path)e.add(this.eq.vec(p));
            for(let a=0;a<=16;a++) {
              this.eq.sample(a/16);
              if(body.curve)e.add(this.eq.vec(body.curve));
              r=Math.max(r,Math.abs(this.eq.value(body.radius??0)));
            }
          }
          const b=e.get(), pad=r*(body.flow!==undefined?1.45:1);
          local={center:b.center,half:[b.half[0]+pad,b.half[1]+pad,b.half[2]+pad]};
        }
        const world=bounds(m,local);
        extent.add(world.center,world.half);
        const projected=bounds(compose(camera,m),local);
        seen.add(projected.center,projected.half);
      });
    }
    const fit=extent.get();
    const screen=seen.get(), center=compose(camera,{...identity,o:fit.center}).o;
    const reference=screen.half.map((h,j)=>h+Math.abs(screen.center[j]-center[j])) as Vec;
    return {fit,reference};
  }
  private primitive(body: Body, small: boolean) {
    const type=body.type, thickness=body.thickness??.1, key=type+':'+thickness+':'+small;
    let geometry=this.shapes.get(key);
    if (!geometry) { geometry=primitive(type,thickness,small); this.shapes.set(key,geometry); }
    return geometry;
  }
  private visit(time: number,params: Params,action: (index: number,m: Basis,body: Body,opacity: number,n:number,i:number)=>void) {
    const eq=this.eq;eq.begin(time,params);
    let budget=720;
    for(let k=0;k<this.parts.length;k++){
      const {source:obj,parent}=this.parts[k];
      const n=clamp(Math.round(eq.value(obj.count)),0,96);
      budget-=n*(1+(obj.dots??0));
      if (budget<0) throw Error('当前参数需要绘制的对象过多');
      if(!n) {this.coords[k]=identity;this.opacity[k]=0;continue;}
      for(let j=0;j<n;j++) {
        eq.instance(j,n);
        const dim=eq.vec(obj.size),scale=eq.vec(obj.scale);
        const relative=pose(eq.vec(obj.pos),eq.vec(obj.rot),scale,eq.vec(obj.pivot));
        const main=parent>=0?compose(this.coords[parent],relative):relative;
        // size 是实体自身尺寸。只有组的 size 和所有对象的 scale 会缩放子坐标。
        const m=stretch(main,dim);
        const opacity=clamp(eq.value(obj.opacity),0,1)*(parent>=0?this.opacity[parent]:1);
        this.coords[k]=obj.type==='group'?m:main;
        this.opacity[k]=opacity;
        if(obj.type!=='group'&&opacity>.001) action(k,m,obj,opacity,n,j);
      }
    }
  }
  private geometry(part: Part,n: number,i:number,time:number,params:Params) {
    const {source:obj,changing,variable}=part,eq=this.eq;
    const small=n>8, key=variable?i:0;
    let cached=part.variants.get(key);
    if(!cached) {cached={mesh:mesh(),params:[],used:0};part.variants.set(key,cached);}
    // n 变化会改变含 n 的几何；只依赖 n 的重复体仍共用一份网格。
    // 同一时刻调镜头、切主题或修改无关参数时，无须再次采样或上传顶点。
    const count=part.count?n:Number(small), phase=changing?time:0;
    if (cached.used===this.serial) return cached;
    cached.used=this.serial;
    const prior=cached.params;
    if ((!this.source.logic || !part.sampled) && cached.count===count && cached.phase===phase &&
        part.controls.every((k,i)=>prior[i]===params[k])) return cached;
    cached.phase=undefined;
    const target=cached.mesh;
    if (obj.surface) {
      surface(target,(u,v)=>{ eq.sample(u,v);return eq.vec(obj.surface!); },small);
    } else {
      const route=new Route(eq,obj,small);
      cached.route=route;
      eq.sample(1);
      const isArrow=obj.type==='arrow';
      const pts=route.shape(isArrow,Math.abs(eq.value(obj.radius!)));
      sweep(target,pts,u=>{eq.sample(u);return eq.value(obj.radius!);},!!obj.closed&&!isArrow,isArrow,small?8:14);
    }
    for(let j=0;j<part.controls.length;j++) prior[j]=params[part.controls[j]];
    cached.phase=phase;cached.count=count;
    return cached;
  }
  frame(time:number,params:Params,palette:Palette): Instance[] {
    // 同一相位移动镜头只改变投影。只留一组坐标，按实际数值核对，避免误用被原地修改的参数。
    if (this.last?.time===time && (!this.source.logic||this.last.params===params) && this.palette===palette && this.source.controls.every(
      (c,i)=>this.inputs[i]===Object.getOwnPropertyDescriptor(params,c.key)?.value)) return this.last.items;
    this.prepareInput(params);
    this.last=undefined;
    if (this.palette!==palette) {
      this.parts.forEach((part,index)=>{
        const { color,highlight }=coating(part.source,index,palette);
        part.paint.color=color;
        part.highlights.color=highlight;
      });
      this.palette=palette;
    }
    this.serial++;
    const instances:Instance[]=[];
    let triangles=0,samples=0;
    this.visit(time,params,(idx,m,obj,opacity,n,i)=>{
      const part=this.parts[idx],small=n>12;
      if (part.sampled && (i===0||part.variable)) {
        samples+=obj.surface?(n>8?165:759):Math.max(48,obj.path?.length??0);
        if(samples>18000)throw Error('当前参数需要的曲面采样过多');
      }
      const cached=part.sampled?this.geometry(part,n,i,time,params):undefined;
      const geo=cached?.mesh ?? this.primitive(obj,small);
      const area=bounds(m,geo.box);
      const center=length(area.center), extent=length(area.half);
      if(!Number.isFinite(center+extent)||center>1e6||extent>1e6)
        throw Error('模型超出显示范围');
      triangles+=geo.indices.length/3;
      if(triangles>420000)throw Error('当前参数需要的网格过大');
      instances.push({matrix:m,mesh:geo,body:idx,opacity,...part.paint});
      if (obj.flow===undefined||!cached?.route?.total||!obj.dots)return;
      const marker=obj.marker??'sphere', key='marker:'+marker;
      let markerMesh=this.shapes.get(key);
      if(!markerMesh){markerMesh=primitive(marker,0,true);this.shapes.set(key,markerMesh);}
      const distance=this.eq.value(obj.flow);
      for(let j=0;j<obj.dots;j++) {
        const u=distance+j/obj.dots;
        this.eq.sample(u-Math.floor(u));
        const diameter=clamp(Math.abs(this.eq.value(obj.radius!))*2.52,.033,cached.route.total*.25);
        const dim=obj.markerSize?this.eq.vec(obj.markerSize):mul(one,diameter);
        const track=marker==='sphere' && !obj.markerSize
          ? {...identity,o:cached.route.at(u)} : cached.route.basis(u,!!obj.closed);
        const matrix=compose(m,stretch(track,dim));
        instances.push({matrix,mesh:markerMesh,body:idx,opacity:1,...part.highlights});
      }
    });
    for (let i=0;i<this.source.controls.length;i++) this.inputs[i]=params[this.source.controls[i].key];
    this.last={time,items:instances,params};
    return instances;
  }
  reading() {
    return this.source.readings.map(r=>{
      let value='—';
      try {
        const v=this.eq.value(r.value),size=Math.abs(v);
        value=size>=1e5 || (size>0 && size<.001) ? v.toExponential(2) : String(Number(v.toFixed(size<1?3:2)));
      } catch { /* 奇点单独显示，与其余读数隔离。 */ }
      return r.label+' '+value+(r.unit?' '+r.unit:'');
    }).join('　·　');
  }
}
