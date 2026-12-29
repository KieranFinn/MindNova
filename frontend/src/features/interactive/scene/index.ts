import type { CreateScene, Frame, Readout } from '../contract.ts';
import { visiblePin } from '../cameraMotion.ts';
import { canvasFamily, canvasScale } from '../canvasFont.ts';
import { Annotations } from './annotations.ts';
import { Device, type DrawItem } from './device.ts';
import { Director } from './director.ts';
import { Assembly, type Instance } from './model.ts';
import { Raster } from './projection.ts';
import { camera, compose, point, type Camera } from './space.ts';

export const createScene: CreateScene = ({ctx,gpu,invalidate,displayed},spec)=>{
  if(spec.kind!=='scene')throw Error('没有收到三维场景描述');
  const model=new Assembly(spec), marks=new Annotations(spec);
  let director = new Director();
  const masks = new Map<number,boolean[]>();
  const empty: number[] = [];
  let device:Device|undefined,raster:Raster|undefined,last:Camera|undefined;
  let parts:Instance[]=[],items:DrawItem[]=[],fail=false,disposed=false;
  const lost=(e:Event)=>{e.preventDefault();device=undefined;fail=true;invalidate?.();};
  const resume=()=>{if(!disposed){fail=false;invalidate?.();}};
  gpu.addEventListener('webglcontextlost',lost);
  gpu.addEventListener('webglcontextrestored',resume);

  function render(cam:Camera,frame:Frame) {
    if(!fail && (!displayed||displayed())) {
      try {
        device??=new Device(gpu);
        device.draw(items,cam,frame.palette);
        gpu.hidden=false;
        if(raster){raster.dispose();raster=undefined;}
        return 'WebGL2';
      } catch {device?.dispose();device=undefined;fail=true;}
    }
    gpu.hidden=true;
    raster??=new Raster(gpu.ownerDocument);
    raster.draw(ctx,items,cam,frame.palette);
    return 'Canvas 3D';
  }
  return {
    prepareInput: params=>model.prepareInput(params),
    draw(frame:Frame): Readout {
      last=undefined;
      if(frame.width<80||frame.height<80){gpu.hidden=true;return {text:'扩大画面继续观察'};}
      const d = frame.direction;
      const guided = d?.tour.mode === 'guide' && !d.tour.manual;
      const focus = guided && d ? d.chapter.focus : empty;
      const shot = d?.chapter.decision?.group ?? d?.chapter.id ?? -1;
      const key = guided && d ? (d.tour.compare===undefined ? shot : 1000+shot*32+d.tour.compare) : -1;
      let mask = masks.get(key);
      if (!mask) {
        mask = spec.objects.map((_,id)=>focus.some(root=>marks.related(id,root)>0));
        masks.set(key,mask);
      }
      let cam: Camera;
      let shown = frame;
      let lit = empty;
      const target=frame.view.selected;
      try {
        parts = model.frame(frame.time,frame.params,frame.palette);
        const active = mask;
        const isolate = focus.length>0 && parts.some(obj=>active[obj.body]);
        if (isolate) lit=focus;
        const view = director.frame(frame,model,parts,active,key);
        shown = {...frame,view};
        cam=camera(shown,spec.camera,model.fit,model.reference);
        const previous = masks.get(director.from);
        const wasIsolated = previous?.some(Boolean);
        items=parts.map(part=>{
          const matrix=compose(cam.matrix,part.matrix);
          const current=isolate ? active[part.body] ? 1 : -1 : marks.related(part.body,target);
          const old=wasIsolated ? previous?.[part.body] ? 1 : -1 : 0;
          const selection=director.from<0 ? current : old+(current-old)*director.mix;
          // 外壳透明度与转场同步。绝不把原本已隐藏的对象显示出来。
          const dim=Math.min(isolate ? .14 : .21,part.opacity*.52);
          const opacity=selection<0 ? part.opacity + (part.opacity-dim)*selection : part.opacity;
          return {...part,matrix,selection,opacity,depth:point(matrix,part.mesh.box.center)[2]};
        });
      } catch {
        gpu.hidden=true;
        ctx.save();
        ctx.font=13*canvasScale(ctx)+'px '+canvasFamily(ctx);ctx.fillStyle=frame.palette.ink;ctx.textAlign='center';
        ctx.fillText('当前参数超出模型的可绘制范围',frame.width/2,frame.height/2);
        ctx.restore();
        return {text:'请调整参数，或点复位后重试。',done:true};
      }
      const renderer=render(cam,frame); last=cam;
      marks.draw(ctx,shown,items,cam,lit,director.framing);
      const pick=spec.objects[target];
      let cue='';
      for(const c of spec.cues)if(c.at<=frame.time)cue=c.text;
      const label=pick?.name;
      const detail=pick?.info || (label?'':cue);
      const readings=model.reading();
      if (d?.tour.mode === 'guide' && !pick) return {renderer,text:readings};
      return {renderer,text:label? label+(detail?' · '+detail:''):cue||readings||'拖动旋转，点选部件查看说明',
        detail:label||cue?readings:undefined};
    },
    pick:(x,y)=>last?marks.pick(items,last,x,y):-1,
    zoomAnchor(view,outside=false) {
      if (!last) return;
      if (!view || view===director.applied()) return marks.selected(outside);
      if (view.selected<0) return;
      const {width,height}=last;
      const cam=camera({width,height,view},spec.camera,model.fit,model.reference);
      return visiblePin(marks.project(parts,cam,view.selected,false,cam.matrix),outside);
    },
    appliedView:()=>director.applied(),
    caseChanged(){
      masks.clear();
      director = new Director();
      last=undefined;
    },
    dispose(){
      disposed=true;
      gpu.removeEventListener('webglcontextlost',lost);
      gpu.removeEventListener('webglcontextrestored',resume);
      device?.dispose();raster?.dispose();
      parts=[];items=[];last=undefined;
    },
  };
};
