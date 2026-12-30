import type { LayoutPosition } from '../../shared/types';
import { NODE_SIZE, family, type Point, type Size, type Topic } from './layout.ts';
import type { Viewport } from './viewport';

export type MapStyle = 'tree' | 'orbit';
/** tree 保留旧版横向坐标的含义。方向仅属于画布，不写入用户的布局选项。 */
export type StarPlane = MapStyle | 'down';
export function treePlane(box:Size,slot:'side'|'bottom'|'full') {
  return slot==='side'||(slot==='full'&&box.height>=box.width)?'down':'tree';
}
export type DotSize = 'small' | 'auto' | 'large';
export type StarPrefs = { layout:MapStyle; size:DotSize; axis:boolean };
export type Constellation = {
  plane:StarPlane; lanes?:Map<string,number>;
  places: Map<string, Point>; levels: Map<string, number>; groups: Set<string>;
  home: Viewport; middle: Point; width:number; height:number; spacing:number;
};
export type StarVisual = { radius:number; hit:number; side?:number; shift:number; width:number; tier:number; cool:boolean };
const {width:w,height:h} = NODE_SIZE;
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(v,max));
const tau=2*Math.PI;

/** 真实树保持创建顺序。只按 parentId 排层，融合与关联仍由来源边单独绘制。 */
export function starLayout(nodes:Record<string,Topic>, pins:LayoutPosition[], box:Size, layout:StarPlane,
  reservation?:{parent:string; remaining:number}):Constellation {
  const {ordered,children,roots}=family(Object.values(nodes));
  const levels=new Map<string,number>(), groups=new Set<string>(), places=new Map<string,Point>();
  const widths=new Map<string,number>(), heights=new Map<string,number>();
  const queue:Topic[]=[];
  const visit=(root:Topic)=>{
    if(levels.has(root.id))return;
    const start=queue.length;
    queue.push(root);levels.set(root.id,0);
    for(let i=start;i<queue.length;i++){
      const n=queue[i], kids=children.get(n.id)??[];
      for(const c of kids){
        if(levels.has(c.id))continue;
        levels.set(c.id,levels.get(n.id)!+1);queue.push(c);
        if(groups.has(n.id)||(!n.parentId&&kids.length>=2&&c===kids[0]))groups.add(c.id);
      }
    }
  };
  roots.forEach(visit);
  // 历史快照即使缺父级或成环也不能丢点、死循环。
  for(const n of ordered)if(!levels.has(n.id)){roots.push(n);visit(n)}
  const kids=(n:Topic)=>(children.get(n.id)??[]).filter(c=>levels.get(c.id)===levels.get(n.id)!+1);
  // 预测只预留同级空间和扇区，绝不把未生成的方向加入节点表或键盘导航。
  const leftFor=(n:Topic)=>reservation?.parent===n.id ? reservation.remaining : 0;
  for(let i=queue.length-1;i>=0;i--){
    const n=queue[i];let leaves=leftFor(n),depth=0;
    for(const child of kids(n)){
      leaves+=widths.get(child.id)!;depth=Math.max(depth,1+heights.get(child.id)!);
    }
    widths.set(n.id,leaves||1);heights.set(n.id,depth);
  }
  const leaves=roots.reduce((s,n)=>s+widths.get(n.id)!,0);
  const depth=roots.reduce((s,n)=>Math.max(s,heights.get(n.id)!),0);
  const width=Math.max(180,box.width),height=Math.max(150,box.height);
  const total=queue.length+(reservation?.remaining??0);
  const mid={x:width/2,y:height/2};
  const set=(n:Topic,x:number,y:number)=>places.set(n.id,{x:x-w/2,y:y-h/2});
  let spacing=42;
  let lanes:Map<string,number>|undefined;
  let spread=0;
  if(layout!=='orbit'){
    // 主轴排层，横轴排同级。全是独立起点时继续竖排，避免在侧栏挤成一行。
    const down=layout==='down'&&depth>0;
    const length=down?height:width, breadth=down?width:height;
    const padding=down?clamp(length*.12,40,82):clamp(length*.12,31,72);
    const reach=length-2*padding;
    const across=breadth-(down?84:76);
    const step=Math.min(Math.max(across,Math.min((leaves-1)*22,breadth*4.6))/Math.max(1,leaves-1),
      down?148:clamp(length*.35,105,175));
    // 竖排按缩放后的真实宽度留出上下边距，避免宽树的起点贴边。
    if(down)spread=step*Math.max(0,leaves-1);
    const expand=Math.min(4.6,Math.max(1,depth*27/reach,down?(spread+56)/width:(leaves-1)*22/across));
    const span=Math.min(reach*expand,depth*(down?230:350)*expand);
    const startAt=length/2-span/2;
    const offsets=new Map<string,number>();
    function block(list:Topic[],start:number,along:number){
      for(const n of list){
        const mass=widths.get(n.id)!;
        const cross=breadth/2+(start+(mass-leaves)/2)*step;
        offsets.set(n.id,start);
        if(down)set(n,cross,along);
        else set(n,along,cross);
        start+=mass;
      }
    }
    block(roots,0,startAt);
    for(const n of queue){
      const p=places.get(n.id)!;
      const at=down?p.y+h/2:p.x+w/2;
      // 分支各自使用余下空间，某一条加深不挤瘪其他子树。
      const remaining=Math.max(heights.get(n.id)!,Math.min(4,depth)-levels.get(n.id)!,1);
      block(kids(n),offsets.get(n.id)!,at+(startAt+span-at)/remaining);
    }
    spacing=Math.min(42,step,depth?span/depth:42);
    if(down&&spread+56>width){
      // 叶子很密时，按各自子树的可用宽度限制圆点和命中区，保留上层节点的辨识度。
      lanes=new Map();
      for(const [id,mass] of widths)lanes.set(id,Math.min(step*mass,span/depth));
    }
  }else{
    const loose=clamp((16-total)/10,0,1);
    // 只有一棵树有分支时，它的起点居中。其他独立起点单独占扇区，不虚构关系。
    const branching=roots.filter(n=>heights.get(n.id)!>0);
    const hub=roots.length===1?roots[0]:branching.length===1?branching[0]:undefined;
    const extent=Math.max(1,depth+Number(!hub));
    const winding=extent>10&&leaves===1;
    const scale=Math.max(1,Math.sqrt(total*1350/(height*width)),winding?1:
      Math.min(4.6,extent*22/Math.max(55,Math.min(width,height)/2-35)));
    const rx=(width/2-33)*scale,ry=(height/2-38)*scale;
    const skew=Math.min(.22,ry/rx*.33);
    const ellipse=Math.sqrt(ry*ry-(skew*rx)**2);
    const sectors=new Map<string,{angle:number;span:number;r:number}>();
    function fan(list:Topic[],angle:number,span:number,r:number,extra=0){
      const count=list.length+extra;
      const weight=list.reduce((s,n)=>s+Math.pow(widths.get(n.id)!,.58),extra);
      let cursor=angle-span/2;
      for(const n of list){
        const arc=span*(.44/count+.56*Math.pow(widths.get(n.id)!,.58)/weight);
        const level=Math.max(1,levels.get(n.id)!+Number(!hub));
        const a=cursor+arc/2+(count===1&&!winding?Math.min(.09,arc*.13)*Math.sin(level*.86):0);
        const rest=heights.get(n.id)!+1;
        const delta=Math.min(1-r,(1-r)/rest*1.06,Math.max([0,.355,.266,.235,.207][Math.min(level,4)]||1,
          count>8 ? .95/rest : 0));
        // 单链沿螺线逐层展开，避免几十层挤在同一条半径上。
        const rr=winding?Math.sqrt(level/extent):r+loose*(1-r)*.82/rest+(1-loose)*delta;
        const angle=winding?a+Math.sqrt(level)*2.25:a;
        const x=rr*rx*Math.cos(angle);
        set(n,mid.x+x,mid.y+rr*ellipse*Math.sin(angle)-skew*x);
        sectors.set(n.id,{angle:a,span:Math.min(arc*.97,Math.PI*1.22),r:rr});
        cursor+=arc;
      }
    }
    if(hub){
      set(hub,mid.x,mid.y);
      fan([...kids(hub),...roots.filter(n=>n!==hub)],-.18,tau,0,leftFor(hub));
    }else fan(roots,-.18,tau,0);
    for(const n of queue){
      if(n===hub)continue;
      const sector=sectors.get(n.id)!;
      fan(kids(n),sector.angle,sector.span,sector.r,leftFor(n));
    }
    spacing=winding?clamp(Math.min(rx,ry)/Math.sqrt(extent)*1.25,15,32):
      Math.min(42,Math.max(22,Math.min(rx,ry)/extent));
  }
  // 手动坐标优先。仅在画布中给相撞的自动点找空位，不写回布局接口。
  const pinned=new Set<string>();
  for(const pin of pins)if(places.has(pin.nodeId)&&Number.isFinite(pin.x)&&Number.isFinite(pin.y)){
    pinned.add(pin.nodeId);places.set(pin.nodeId,{x:pin.x,y:pin.y});
  }
  if(layout==='orbit'||pinned.size){
    const gap=layout==='orbit'?Math.min(42,spacing*1.15,Math.max(24,Math.sqrt(width*height/queue.length)*.58)):Math.min(25,spacing);
    spacing=Math.min(spacing,gap);
    const seen=new Map<string,Point[]>();
    const cell=(v:number)=>Math.floor(v/gap);
    const reserve=(p:Point)=>{
      const key=cell(p.x)+'/'+cell(p.y);
      const row=seen.get(key)??[];row.push(p);seen.set(key,row);
    };
    const free=({x,y}:Point)=>{
      const cx=cell(x),cy=cell(y);
      for(let i=cx-1;i<=cx+1;i++)for(let j=cy-1;j<=cy+1;j++){
        if(seen.get(i+'/'+j)?.some(p=>(p.x-x)**2+(p.y-y)**2<gap*gap*.94))return false;
      }
      return true;
    };
    pinned.forEach(id=>reserve(places.get(id)!));
    for(const n of queue){
      if(pinned.has(n.id))continue;
      const p=places.get(n.id)!;
      let q=p;
      if(!free(p)){
        let best=Infinity;
        for(let i=1;i<=96;i++){
          const d=Math.sqrt(i)*gap*.32;
          if(d>best)break;
          const x=p.x+d*Math.cos(i*2.4),y=p.y+d*Math.sin(i*2.4);
          const overflow=Math.max(0,Math.abs(x+w/2-mid.x)-width/2+27,Math.abs(y+h/2-mid.y)-height/2+33);
          if(d+overflow<best&&free({x,y})){q={x,y};best=d+overflow}
        }
      }
      places.set(n.id,q);reserve(q);
    }
  }
  let left=0,top=0,right=width,bottom=height;
  if(lanes&&!pinned.size){
    // 包含暂未到达的同级预测位置，流式补齐时视口不移动。
    left=mid.x-spread/2-28;right=mid.x+spread/2+28;
  }
  for(const p of places.values()){
    left=Math.min(left,p.x+w/2-28);right=Math.max(right,p.x+w/2+28);
    top=Math.min(top,p.y+h/2-35);bottom=Math.max(bottom,p.y+h/2+35);
  }
  const zoom=Math.max(.2,Math.min(width/(right-left),height/(bottom-top)));
  const home={zoom,x:mid.x-(left+right)/2*zoom,y:mid.y-(top+bottom)/2*zoom};
  return {plane:layout,places,levels,groups,home,middle:mid,width,height,spacing,lanes:pinned.size?undefined:lanes};
}

/** 按当前视口分配标题空位。拥挤时只收起标题，保留节点与全部关系。 */
export function starLabels(map:Constellation,nodes:Record<string,Topic>,active:string|null,path:Set<string>,prefs:StarPrefs){
  const result=new Map<string,StarVisual>();
  const {places,levels,groups,width,height,home}=map;
  const taken=new Map<string,number[][]>();
  const reserve=(x:number,y:number,rx:number,ry:number,write=true)=>{
    const l=x-rx,r=x+rx,t=y-ry,b=y+ry;
    for(let i=Math.floor(l/80);i<=Math.floor(r/80);i++)for(let j=Math.floor(t/40);j<=Math.floor(b/40);j++){
      const key=i+'/'+j,block=taken.get(key)??[];
      if(write){block.push([l,t,r,b]);taken.set(key,block)}
      else if(block.some(v=>v[0]<r&&v[2]>l&&v[1]<b&&v[3]>t))return false;
    }
    return true;
  };
  const main=active?nodes[active]:null;
  const parents=new Set(Object.values(nodes).map(n=>n.parentId));
  const items=Object.values(nodes).map(n=>{
    const level=levels.get(n.id)??0;
    const close=n.parentId===active||n.id===main?.parentId||(!!main?.parentId&&n.parentId===main.parentId);
    const rank=n.id===active?5:n.predicted?4.5:prefs.axis&&path.has(n.id)?4:close?3:level<2||(level===2&&width>490)?2:1;
    const p=places.get(n.id)!;
    const x=(p.x+w/2)*home.zoom+home.x,y=(p.y+h/2)*home.zoom+home.y;
    let diameter=rank===5?Math.max(15,(prefs.layout==='orbit'?23:19)-(prefs.size==='small'?5:0)):n.predicted?16:prefs.size==='small'?7:prefs.size==='large'?18:
      rank>=4?16:rank===3?13:level<2?14:rank===2?10:7;
    const lane=map.lanes?.get(n.id);
    diameter=lane?Math.min(diameter/home.zoom,lane*.76):
      Math.min(diameter/Math.sqrt(home.zoom),Math.max(rank===5?19:7,map.spacing*.78));
    const hit=lane?Math.min(38/home.zoom,lane-1):Math.min(38,map.spacing-1);
    const dot:StarVisual={radius:diameter/2,hit:Math.max(diameter,hit),shift:0,width:0,tier:level,cool:groups.has(n.id)};
    result.set(n.id,dot);
    reserve(x,y,diameter*home.zoom/2+2,diameter*home.zoom/2+2);
    return {n,dot,rank,x,y};
  });
  items.sort((a,b)=>b.rank-a.rank||(a.rank===4?b.dot.tier-a.dot.tier:0)||b.n.rounds-a.n.rounds);
  for(const {n,dot,rank,x,y} of items){
    if(rank<3&&prefs.size!=='large'&&(rank===1||prefs.size==='small'))continue;
    const size=rank===5?14:12;
    const limit=items.length<=9?Math.min(172,width*.4):Math.min(rank>=4?118:94,Math.max(47,width*.31));
    let length=0;
    for(const ch of n.title)length+=ch.charCodeAt(0)<128?size*.62:size;
    const span=Math.min(limit,length+7);
    const gap=dot.radius*home.zoom+(rank===5&&prefs.layout==='orbit'?15:5);
    const labelHeight=18;
    const mid=clamp(x,span/2+3,width-span/2-3);
    const above=[mid,y-gap-10],below=[mid,y+gap+10];
    const sides=[[x+gap+span/2,y],[x-gap-span/2,y]];
    const slots=map.plane==='down'&&parents.has(n.id)
      ? dot.tier===0||map.lanes?[above,...sides,below]:[...sides,above,below]
      : [below,above,...sides];
    for(const [cx,cy] of slots){
      if(cx-span/2<1||cx+span/2>width-1||cy<10||cy>height-10)continue;
      if(!reserve(cx,cy,span/2+1,labelHeight/2,false))continue;
      reserve(cx,cy,span/2+1,labelHeight/2);
      dot.width=span;dot.side=(cy-y)/home.zoom;dot.shift=(cx-x)/home.zoom;break;
    }
  }
  return result;
}
