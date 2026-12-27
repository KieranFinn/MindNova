import type { Frame, Model } from '../contract.ts';
import type { DrawItem } from './device.ts';
import { point, clamp, type Camera, type Projection } from './space.ts';
import { pickSolid } from './projection.ts';

type Hit = { index:number; left:number; right:number; top:number; bottom:number };
type Label = { index:number; pt:Projection; name:string; selected:boolean; hue:string; y:number };

const font='-apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif';
function trim(ctx: CanvasRenderingContext2D,name:string,space:number) {
  if (ctx.measureText(name).width<=space) return name;
  const chars=Array.from(name);
  while(chars.length>2 && ctx.measureText(chars.join('')+'…').width>space)chars.pop();
  return chars.join('')+'…';
}

/** 可读标注分两侧避让。选择和缩放保持对同一部件的引用，不依赖屏幕坐标。 */
export class Annotations {
  private hits:Hit[]=[];
  private pin?:{x:number;y:number};
  private ancestors: number[][];
  private marks = new Map<number,Projection>();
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
  selected() {return this.pin;}
  pick(items:DrawItem[],cam:Camera,x:number,y:number) {
    for(const h of this.hits)if(x>=h.left&&x<=h.right&&y>=h.top&&y<=h.bottom)return h.index;
    const raw=pickSolid(items,cam,x,y);
    if(raw<0)return -1;
    return this.ancestors[raw].find(i=>this.source.objects[i].name)??raw;
  }
  draw(ctx:CanvasRenderingContext2D,frame:Frame,items:DrawItem[],cam:Camera,focus:number[] = []) {
    const {width,height,palette,view}=frame;
    this.hits=[];this.marks.clear();this.pin=undefined;
    for(const item of items) {
      const body=this.source.objects[item.body];
      if (!body.name && item.body!==view.selected && this.ancestors[item.body].length===1) continue;
      const pts=item.mesh.vertices;
      const at=body.type==='tube'||body.type==='arrow'? Math.floor(pts.length/12)*6:-1;
      const pt=cam.project(point(item.matrix,at<0?item.mesh.box.center:[pts[at],pts[at+1],pts[at+2]]));
      for(const key of this.ancestors[item.body]) {
        if(!this.source.objects[key].name && key!==view.selected)continue;
        const prior=this.marks.get(key);
        if(!prior || (pt.z>prior.z && this.source.objects[key].type!=='group' &&
          this.source.objects[key].type!=='tube' && this.source.objects[key].type!=='arrow'))this.marks.set(key,pt);
      }
    }
    const pin=this.marks.get(view.selected);
    if(pin)this.pin={x:pin.x/width,y:pin.y/height};
    if(view.labels===0 || width<155)return;
    const columns:[Label[],Label[]]=[[],[]];
    const compact=width<500,thin=width<345;
    for(const [index,pt] of this.marks) {
      if (focus.length && !focus.includes(index)) continue;
      const obj=this.source.objects[index],selected=index===view.selected || focus.includes(index);
      if(!obj.name || pt.x<1 || pt.x>width-1 || pt.y<1 || pt.y>height-1)continue;
      const side=pt.x>width*.56?1:pt.x<width*.44?0:columns[0].length>columns[1].length?1:0;
      columns[side].push({index,pt,name:obj.name,hue:obj.color,selected,y:pt.y});
    }
    const margin=compact?7:12,gap=compact?27:32;
    const cap=Math.max(1,Math.min(thin?2:compact?3:5,Math.floor((height-42)/gap)));
    ctx.save();
    ctx.lineJoin=ctx.lineCap='round';ctx.textBaseline='middle';
    columns.forEach((all,side)=>{
      const labels=all.sort((a,b)=>Number(b.selected)-Number(a.selected)||a.index-b.index).slice(0,cap);
      labels.sort((a,b)=>a.y-b.y);
      const min=20,max=height-(side===0&&width>=490?46:19);
      let last=min-gap;
      for(const label of labels){label.y=Math.max(last+gap,label.y);last=label.y;}
      last=max+gap;
      for(let i=labels.length-1;i>=0;i--){const l=labels[i];l.y=Math.min(l.y,last-gap);last=l.y;}
      for(const l of labels) {
        const {pt,selected,hue}=l;
        const y=clamp(l.y,min,max);
        const divider=width*(thin?.20:.185);
        const x=side?width-margin:margin,dir=side?-1:1;
        ctx.font=(selected?'600 ':'500 ')+(compact?11:12)+'px '+font;
        const name=trim(ctx,l.name,Math.max(28,Math.min(150,divider-margin-8)));
        const w=ctx.measureText(name).width+14;
        const left=side?x-w:x,right=left+w;
        const end=x+dir*(w-3),bend=end+dir*clamp(Math.abs(pt.x-end)*.21,4,22);
        const line=()=>{
          ctx.beginPath();ctx.moveTo(pt.x,pt.y);ctx.lineTo(bend,y);ctx.lineTo(end,y);ctx.stroke();
        };
        ctx.globalAlpha=selected?1:.68;
        ctx.strokeStyle=palette.bg;ctx.lineWidth=2.8;line();
        ctx.strokeStyle=selected?hue:palette.muted;ctx.lineWidth=selected?1.6:.85;line();
        ctx.globalAlpha=.94;
        ctx.beginPath();ctx.arc(pt.x,pt.y,selected?4.4:2.8,0,2*Math.PI);
        ctx.fillStyle=hue;ctx.fill();ctx.lineWidth=1.2;ctx.strokeStyle=palette.bg;ctx.stroke();
        ctx.beginPath();ctx.roundRect(left,y-10.5,w,21,6);
        ctx.fillStyle=palette.bg;ctx.globalAlpha=selected?.99:.9;ctx.fill();
        if(selected) {ctx.strokeStyle=hue;ctx.lineWidth=1.1;ctx.stroke();}
        ctx.globalAlpha=1;ctx.fillStyle=palette.ink;ctx.textAlign='center';ctx.fillText(name,left+w/2,y+.3);
        this.hits.push({index:l.index,left:left-4,right:right+4,top:y-13,bottom:y+13});
      }
    });
    if(width>=490 && height>190) {
      const x=28,y=height-28;
      const axes=[cam.matrix.x,cam.matrix.y,cam.matrix.z];
      ctx.lineWidth=1.4;ctx.font='500 9px '+font;ctx.textAlign='center';
      axes.forEach((v,i)=>{
        ctx.strokeStyle=ctx.fillStyle=[palette.danger,palette.accent,palette.secondary][i];
        ctx.globalAlpha=.7+v[2]*.25;
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+v[0]*14,y-v[1]*14);ctx.stroke();
        ctx.fillText('XYZ'[i],x+v[0]*20,y-v[1]*20);
      });
    }
    ctx.restore();
  }
}
