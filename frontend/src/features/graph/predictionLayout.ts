import { NODE_SIZE, type Point, type Size, type Topic } from './layout.ts';
import type { Constellation, StarPlane } from './starLayout.ts';

/** 只给本页方向预留触摸空间，坐标以原图中的来源节点为原点。 */
export function predictionLayout(parent:Topic, items:Topic[], size:Size, bound:number|null,
  selected:number, requested?:number, plane:StarPlane='down') {
  const {width,height}=size;
  const across=plane==='tree';
  const breadth=across?height:width, length=across?width:height;
  const lanes=Math.max(1,Math.min(4,Math.floor((breadth-32)/66)));
  const capacity=Math.min(bound??Infinity,lanes*(length>=420?2:1),plane==='orbit'?4:8);
  const pages=Math.max(1,Math.ceil(items.length/capacity));
  const page=Math.max(0,Math.min(pages-1,requested??Math.floor(Math.max(0,selected)/capacity)));
  const slots:Point[]=[{x:0,y:0}];
  const rows=Math.ceil(capacity/lanes);
  for(let i=0;i<capacity;i++){
    if(plane==='orbit'){
      const angle=(i+.5)*2*Math.PI/capacity-.24;
      slots.push({x:Math.cos(angle)*Math.max(28,width/2-60),y:Math.sin(angle)*Math.max(30,height*.33)});
      continue;
    }
    const row=Math.floor(i/lanes), count=Math.min(lanes,capacity-row*lanes);
    const gap=Math.min(142,(breadth-(across?86:120))/Math.max(1,count-1));
    const cross=(i%lanes-(count-1)/2)*gap;
    const depth=(row+1)*Math.min(180,(length*.71-50)/rows);
    slots.push(across?{x:depth,y:cross}:{x:cross,y:depth});
  }
  const shown:Record<string,Topic>={[parent.id]:parent};
  const positions=[{nodeId:parent.id,...slots[0]}];
  items.slice(page*capacity,(page+1)*capacity).forEach((item,i)=>{
    shown[item.id]=item;
    positions.push({nodeId:item.id,...slots[i+1]});
  });
  return {shown,positions,slots,pages,page};
}

/** 保留原图和手调位置，只移动相机。方向挤到已有星点时就近换一个空位。 */
export function focusDirections(base:Constellation,group:ReturnType<typeof predictionLayout>,expanded:boolean):Constellation {
  const {width,height,plane}=base;
  const [source,...directions]=group.positions, origin=base.places.get(source.nodeId);
  if(!origin)return base;
  const x=plane==='tree'?width*.27:width/2;
  const above=base.places.get(group.shown[source.nodeId].parentId??'');
  const headroom=above?origin.y-above.y+44:0;
  const bottom=height-Math.max(...group.slots.map(p=>p.y))-46;
  const y=plane==='down'?Math.max(42,Math.min(bottom,Math.max(height*.29,headroom))):height/2;
  const home={x:x-origin.x-NODE_SIZE.width/2,y:y-origin.y-NODE_SIZE.height/2,zoom:1};
  const places=new Map(base.places), levels=new Map(base.levels);
  const level=(levels.get(source.nodeId)??0)+1;
  if(expanded)for(const item of directions){
    let best={x:origin.x+item.x,y:origin.y+item.y}, clearance=0;
    for(const shift of [0,48,-48,96,-96]){
      const dx=item.x+(plane==='tree'?shift:0),dy=item.y+(plane!=='tree'?shift:0);
      if(x+dx<50||x+dx>width-50||y+dy<30||y+dy>height-40)continue;
      const at={x:origin.x+dx,y:origin.y+dy};
      let gap=Infinity;
      for(const other of places.values())gap=Math.min(gap,Math.hypot(at.x-other.x,at.y-other.y));
      if(gap>clearance){best=at;clearance=gap}
      if(gap>=48)break;
    }
    places.set(item.nodeId,best);
    levels.set(item.nodeId,level);
  }
  return {...base,places,levels,home};
}
