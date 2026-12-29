import type { Frame, Model } from '../contract.ts';
import type { DrawItem } from './device.ts';
import type { Director } from './director.ts';
import { visiblePin } from '../cameraMotion.ts';
import { canvasFamily, canvasScale } from '../canvasFont.ts';
import type { Instance } from './model.ts';
import { point, clamp, compose, type Basis, type Camera, type Projection } from './space.ts';
import { pickSolid } from './projection.ts';
import { bodyTone } from './appearance.ts';

type Hit = { index:number; left:number; right:number; top:number; bottom:number };
type Label = { index:number; pt:Projection; name:string; selected:boolean; hue:string };

function trim(ctx: CanvasRenderingContext2D,name:string,space:number) {
  const width=ctx.measureText(name).width;
  if (width<=space) return {name,width};
  const chars=Array.from(name);
  let lo=0,hi=chars.length;
  while (lo+1<hi) {
    const mid=(lo+hi)>>1;
    if (ctx.measureText(chars.slice(0,mid).join('')+'…').width<=space) lo=mid;
    else hi=mid;
  }
  name=chars.slice(0,lo).join('')+'…';
  return {name,width:ctx.measureText(name).width};
}

/** 可读标注分两侧避让。选择和缩放保持对同一部件的引用，不依赖屏幕坐标。 */
export class Annotations {
  private hits:Hit[]=[];
  private pin?:{x:number;y:number};
  private ancestors: number[][];
  private marks = new Map<number,Projection>();
  private names = new Map<number,{name:string;width:number;space:number;font:string;side:number}>();
  private source:Model;
  constructor(spec:Model) {
    this.source=spec;
    this.ancestors=[];
    const ids=new Map<string,number>();
    spec.objects.forEach((obj,index)=>{
      const previous=obj.parent?ids.get(obj.parent):undefined;
      this.ancestors.push([index,...(previous!=null?this.ancestors[previous]:[])]);
      ids.set(obj.id,index);
    });
  }
  related(item:number,target:number) {
    return target<0 ? 0 : this.ancestors[item].includes(target)?1:-1;
  }
  selected(outside=false) {return visiblePin(this.pin,outside);}
  pick(items:DrawItem[],cam:Camera,x:number,y:number) {
    for(const h of this.hits)if(x>=h.left&&x<=h.right&&y>=h.top&&y<=h.bottom)return h.index;
    const raw=pickSolid(items,cam,x,y);
    if(raw<0)return -1;
    return this.ancestors[raw].find(i=>this.source.objects[i].name)??raw;
  }
  /** 重用标注的投影和前后遮挡规则。按钮连按时仅投影所选部件，不生成网格或重绘。 */
  project(items:Instance[],cam:Camera,selected:number,labels:boolean,base?:Basis) {
    this.marks.clear();
    if (!labels && selected<0) return;
    for (const item of items) {
      const body=this.source.objects[item.body];
      if (!labels && !this.ancestors[item.body].includes(selected)) continue;
      if (!body.name && item.body!==selected && this.ancestors[item.body].length===1) continue;
      const pts=item.mesh.vertices;
      const at=body.type==='tube'||body.type==='arrow'? Math.floor(pts.length/12)*6:-1;
      const matrix=base ? compose(base,item.matrix) : item.matrix;
      const pt=cam.project(point(matrix,at<0?item.mesh.box.center:[pts[at],pts[at+1],pts[at+2]]));
      for(const key of this.ancestors[item.body]) {
        if(key!==selected && (!labels || !this.source.objects[key].name))continue;
        const prior=this.marks.get(key);
        if(!prior || (pt.z>prior.z && this.source.objects[key].type!=='group' &&
          this.source.objects[key].type!=='tube' && this.source.objects[key].type!=='arrow'))this.marks.set(key,pt);
      }
    }
    const pin=this.marks.get(selected);
    return pin && {x:pin.x/cam.width,y:pin.y/cam.height};
  }
  draw(ctx:CanvasRenderingContext2D,frame:Frame,items:DrawItem[],cam:Camera,focus:number[] = [],framing?:Director['framing']) {
    const {width,height,palette,view}=frame;
    const font=canvasFamily(ctx), scale=canvasScale(ctx);
    this.hits.length=0;
    const labels=view.labels!==0 && width>=155;
    this.pin=this.project(items,cam,view.selected,labels);
    if (!labels)return;
    const columns:[Label[],Label[]]=[[],[]];
    const compact=width<500,thin=width<345;
    // 多相位包围盒只随镜头变化。标注靠近模型，越过中线一小段后才换侧。
    const origin=cam.center[0]+(framing?.offset??0)*view.zoom;
    const halfWidth=framing?framing.halfWidth*view.zoom:cam.halfWidth;
    const center=clamp(origin,width*.32,width*.68);
    const slack=clamp(halfWidth*.24,8,42);
    const reach=halfWidth*1.055+(compact?16:24);
    for(const [index,pt] of this.marks) {
      if (focus.length && !focus.includes(index)) continue;
      const obj=this.source.objects[index],selected=index===view.selected || focus.includes(index);
      if(!obj.name || pt.x<1 || pt.x>width-1 || pt.y<1 || pt.y>height-1)continue;
      const side=Math.abs(pt.x-center)<=slack
        ? this.names.get(index)?.side ?? Number(columns[0].length>columns[1].length)
        : Number(pt.x>center);
      columns[side].push({index,pt,name:obj.name,hue:bodyTone(obj,index,palette),selected});
    }
    const extra=Math.max(0,scale-1)*12;
    const margin=compact?7:12,gap=(compact?27:32)+extra;
    const half=(21+extra)/2;
    const cap=Math.max(1,Math.min(thin?2:compact?3:5,Math.floor((height-42)/gap)));
    const space=clamp(width*(thin?.20:.185)*Math.max(1,Math.sqrt(scale))-margin-8,28,150*scale);
    ctx.save();
    ctx.lineJoin=ctx.lineCap='round';ctx.textBaseline='middle';
    columns.forEach((all,side)=>{
      const labels=all.sort((a,b)=>Number(b.selected)-Number(a.selected)||a.index-b.index).slice(0,cap);
      labels.sort((a,b)=>a.pt.y-b.pt.y);
      const max=height-(side===0&&width>=490?46:19);
      const dir=side?-1:1,edge=origin-dir*reach;
      let min=20;
      for(const [i,l] of labels.entries()) {
        const {pt,selected,hue}=l;
        // 相邻标记靠拢时两边各让一步，避免把最后一行推得很远。每列最多五行。
        let y=pt.y,total=y;
        for (let j=i+1;j<labels.length;j++) {
          total+=labels[j].pt.y-gap*(j-i);
          y=Math.min(y,total/(j-i+1));
        }
        y=clamp(y,min,max-gap*(labels.length-i-1));
        min=y+gap;
        const face=(selected?'600 ':'500 ')+(compact?11:12)*scale+'px '+font;
        ctx.font=face;
        let fit=this.names.get(l.index);
        if (!fit || fit.font!==face || fit.space!==space) {
          fit={...trim(ctx,l.name,space),space,font:face,side};
          this.names.set(l.index,fit);
        } else fit.side=side;
        const {name}=fit, w=fit.width+14;
        const x=side?Math.min(width-margin,Math.max(edge,pt.x+18)+w)
          :Math.max(margin,Math.min(edge,pt.x-18)-w);
        const left=side?x-w:x,right=left+w;
        const end=x+dir*(w-3),bend=end+dir*clamp(Math.abs(pt.x-end)*.21,4,22);
        const line=()=>{
          ctx.beginPath();ctx.moveTo(pt.x,pt.y);ctx.lineTo(bend,y);ctx.lineTo(end,y);ctx.stroke();
        };
        ctx.globalAlpha=selected?1:.68;
        ctx.strokeStyle=palette.bg;ctx.lineWidth=2.8;line();
        ctx.strokeStyle=selected?palette.accent:palette.muted;ctx.lineWidth=selected?1.6:.85;line();
        ctx.globalAlpha=.94;
        ctx.beginPath();ctx.arc(pt.x,pt.y,selected?4.4:2.8,0,2*Math.PI);
        ctx.fillStyle=hue;ctx.fill();ctx.lineWidth=1.2;ctx.strokeStyle=palette.bg;ctx.stroke();
        if (selected) {
          ctx.beginPath();ctx.arc(pt.x,pt.y,5.4,0,2*Math.PI);
          ctx.lineWidth=1;ctx.strokeStyle=palette.accent;ctx.stroke();
        }
        ctx.beginPath();ctx.roundRect(left,y-half,w,2*half,6);
        ctx.fillStyle=palette.bg;ctx.globalAlpha=selected?.99:.9;ctx.fill();
        if(selected) {ctx.strokeStyle=palette.accent;ctx.lineWidth=1.1;ctx.stroke();}
        ctx.globalAlpha=1;ctx.fillStyle=palette.ink;ctx.textAlign='center';ctx.fillText(name,left+w/2,y+.3);
        this.hits.push({index:l.index,left:left-4,right:right+4,top:y-half-2.5,bottom:y+half+2.5});
      }
    });
    if(width>=490 && height>190) {
      const x=28,y=height-28;
      const axes=[cam.matrix.x,cam.matrix.y,cam.matrix.z];
      ctx.lineWidth=1.4;ctx.font='500 '+9*scale+'px '+font;ctx.textAlign='center';
      const colors=[palette.danger,palette.accent,palette.secondary];
      axes.forEach((v,i)=>{
        const tx=x+v[0]*20,ty=y-v[1]*20;
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+v[0]*14,y-v[1]*14);
        ctx.globalAlpha=.94;
        ctx.strokeStyle=palette.bg;ctx.lineWidth=3.4;ctx.stroke();ctx.strokeText('XYZ'[i],tx,ty);
        ctx.strokeStyle=ctx.fillStyle=colors[i];
        ctx.globalAlpha=.88+v[2]*.12;
        ctx.lineWidth=1.4;ctx.stroke();
        ctx.fillText('XYZ'[i],tx,ty);
      });
    }
    ctx.restore();
  }
}
