import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { LayoutPosition } from '../../shared/types';
import { preferences } from '../../shared/preferences';
import { Modal } from '../../shared/Modal';
import type { BranchPad } from '../intent/useIntentEngine';
import { FindNode } from '../views/ViewLinks';
import { GraphView } from './GraphView';
import type { Topic } from './layout';
import { treePlane, type StarPlane, type StarPrefs } from './starLayout';
import { useMapBox, useScopeMotion } from './useMapBox';
import { chooseBranch, greet } from '../companion/roam';
import { useBranchView } from './useBranchView';
import { useDirectionSwipe } from './useDirectionSwipe';
import { MapPages } from './MapPages';
import { onPhone } from '../../shared/shell';
import './stars.css';

type Props = ComponentProps<typeof GraphView> & {
  full:boolean; tidy:number; transferring:boolean; pad?:BranchPad; parent?:Topic;
  leaveFull?:()=>void; hidePredictions?:()=>void;
};

const key='mindnova.stars.v1';
function initialPrefs():StarPrefs {
  let p:Partial<StarPrefs> | null = null;
  try { p=JSON.parse(preferences.getItem(key) || 'null'); } catch { /* 兼容已损坏的偏好 */ }
  return {layout:p?.layout==='orbit'?'orbit':'tree', size:p?.size==='large'||p?.size==='small'?p.size:'auto', axis:p?.axis!==false};
}

function MapSwitch({prefs,down,change}:{prefs:StarPrefs; down:boolean; change:(p:Partial<StarPrefs>)=>void}) {
  return <div className="star-switch" role="group" aria-label="星图布局">
    <button aria-pressed={prefs.layout==='tree'} title={down?'从上往下展开':'从左向右展开'}
      data-direction={down?'down':'right'} onClick={()=>change({layout:'tree'})}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10H16M6 10C11 10 8 4 15 4M6 10C11 10 8 16 15 16"/>
        <circle cx="3" cy="10" r="1.5"/>{[4,10,16].map(y=><circle key={y} cx="16" cy={y} r="1"/>)}</svg>树状脉络
    </button>
    <button aria-pressed={prefs.layout==='orbit'} onClick={()=>change({layout:'orbit'})}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><ellipse cx="10" cy="10" rx="10" ry="5" transform="rotate(-40 10 10)"/>
        <circle cx="10" cy="10" r="1.75"/><circle cx="15" cy="3" r="1.5"/></svg>环形星轨
    </button>
    <div className="star-sizing" role="group" aria-label="节点大小">
      {([['small','小球'],['auto','自适应'],['large','大球']] as const).map(([size,name])=>
        <button key={size} aria-pressed={prefs.size===size} onClick={()=>change({size})}>{name}</button>)}
    </div>
    <select aria-label="节点大小" value={prefs.size} onChange={e=>change({size:e.target.value as StarPrefs['size']})}>
      <option value="small">小球</option><option value="auto">自适应</option><option value="large">大球</option>
    </select>
    <button aria-label="聚焦轴" title="聚焦轴 · 突出当前路径" aria-pressed={prefs.axis} onClick={()=>change({axis:!prefs.axis})}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 14C11 14 8 5 15 5"/><circle cx="4" cy="14" r="2"/><circle cx="16" cy="5" r="2"/></svg>
      <span>聚焦轴</span>
    </button>
  </div>;
}

/** 列表只发送短暂的路径提示，绝不改变选择、取景或面板开合。 */
function useListPreview() {
  const [id,set]=useState<string>();
  useEffect(()=>{
    const see=(e:EventTarget|null)=>set(e instanceof Element ? e.closest<HTMLElement>('.node-tree .tree-row[data-space-node]')?.dataset.spaceNode : undefined);
    const over=(e:PointerEvent)=>{if(!e.buttons&&e.pointerType!=='touch')see(e.target)};
    const out=(e:PointerEvent)=>{if(!e.relatedTarget||e.buttons)see(null)};
    const clear=()=>set(undefined);
    window.addEventListener('pointerover',over);
    window.addEventListener('pointerout',out);
    window.addEventListener('pointerdown',clear);
    window.addEventListener('blur',clear);
    return ()=>{
      window.removeEventListener('pointerover',over);
      window.removeEventListener('pointerout',out);
      window.removeEventListener('pointerdown',clear);
      window.removeEventListener('blur',clear);
    };
  },[]);
  return id;
}

// 旧卡片坐标没有所属布局。自动排布只沿用在该布局明确拖过的位置。
const pinKey='mindnova.stars.pins.v1';
type Pin = LayoutPosition & {layout:StarPlane};
function readPins(){
  const result=new Map<string,Pin>();
  try{
    const rows=JSON.parse(preferences.getItem(pinKey)||'[]');
    if(Array.isArray(rows))for(const p of rows.slice(-1200)){
      if(typeof p?.nodeId==='string'&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&
        (p.layout==='tree'||p.layout==='down'||p.layout==='orbit'))result.set(p.nodeId,p);
    }
  }catch{ /* 无标记的坐标仍可通过手动位置查看。 */ }
  return result;
}
function useStarPins(points:LayoutPosition[],layout:StarPlane,ready:boolean){
  const [pins,update]=useState(readPins);
  const previous=useRef<Map<string,LayoutPosition>>();
  useLayoutEffect(()=>{
    if(!ready)return;
    const before=previous.current;
    previous.current=new Map(points.map(p=>[p.nodeId,p]));
    if(!before)return;
    const moved=points.filter(p=>{
      const old=before.get(p.nodeId);
      return !old||old.x!==p.x||old.y!==p.y;
    });
    if(!moved.length)return;
    const next=readPins();
    for(const p of moved){
      next.delete(p.nodeId);
      next.set(p.nodeId,{nodeId:p.nodeId,x:p.x,y:p.y,layout});
    }
    preferences.setItem(pinKey,JSON.stringify([...next.values()].slice(-1200)));
    update(next);
  },[points,layout,ready]);
  return useMemo(()=>points.filter(p=>{
    const saved=pins.get(p.nodeId);
    return saved?.layout===layout&&p.x===saved.x&&p.y===saved.y;
  }),[points,pins,layout]);
}

export function StarMap({full,tidy,transferring,pad,parent,leaveFull,hidePredictions,...props}:Props) {
  const {box,size,frame,visible,dock,setDock}=useMapBox(true,full,true);
  const [prefs,setPrefs]=useState(initialPrefs);
  const tree=treePlane(size,full?'full':'side');
  const plane=prefs.layout==='orbit'?'orbit':tree;
  const [restore,setRestore]=useState(false);
  const pins=useStarPins(props.positions,plane,!!Object.keys(props.nodes).length);
  // 显式查看旧位置时进出全屏仍留在手动视图。自动排布才根据方向筛选。
  const manual=restore&&props.positions.length>0;
  const positions=manual?props.positions:pins;
  useEffect(()=>{if(!props.positions.length)setRestore(false)},[props.positions.length]);
  const change=(patch:Partial<StarPrefs>)=>{
    if(patch.layout)setRestore(false);
    const next={...prefs,...patch};
    preferences.setItem(key,JSON.stringify(next));
    setPrefs(next);
  };
  const [finding,find]=useState(false);
  const [menu,present]=useState<string>();
  const [jump,locate]=useState<{id:string}>();
  const preview=useListPreview();
  useScopeMotion(box,plane);
  const {nodes,map,branch,phase,rows,page,pages,paginate}=useBranchView({
    real:props.nodes,positions,size,plane,full,visible,parent,pad,
  });
  const pick=pad?.pick&&'intent-'+pad.pick.id;
  const active=pick&&nodes[pick]?pick:props.activeNodeId;
  const direction=(id:string)=>pad?.rows.find(r=>'intent-'+r.id===id);
  const scope=onPhone && visible && pad?.readyForShortcut && !menu && phase!=='focusing'
    ?JSON.stringify([pad.key,rows,page,full,plane,frame]):undefined;
  const swipe=useDirectionSwipe(scope,(id,action)=>{
    const item=direction(id);
    if(!scope||!pad||!item||!nodes[id]?.predicted)return;
    if(action==='accept'){
      leaveFull?.();
      chooseBranch('node:'+id);
    }
    pad.applyDirection(item,action);
  });
  const choose=(id:string,click?:React.MouseEvent)=>{
    if(pad && (id===parent?.id||nodes[id]?.predicted)){
      const row=direction(id);
      if(!row&&id!==parent?.id)return;
      leaveFull?.();
      if(row)chooseBranch('node:'+id);
      pad.pickItem(row,click);
    }else if(props.nodes[id]) props.onSelect(id,click);
  };
  const showMenu:NonNullable<Props['onMenu']>=(id,at,click)=>{
    if(pad&&nodes[id]?.predicted&&pad.rejectItem(direction(id),click))return;
    if(pad&&(id===parent?.id||nodes[id]?.predicted))present(id);
    else (props.onMenu??props.spaces?.showMenu)?.(id,at);
  };
  return <>
    <MapSwitch prefs={prefs} down={tree==='down'} change={change}/>
    {finding&&<FindNode nodes={Object.values({ ...props.nodes, ...props.spaces?.spaces.parked })} onClose={()=>find(false)}
      onSelect={id=>{
        find(false);
        const owner = props.spaces?.spaces.owners.get(id);
        if (owner) leaveFull?.();
        else locate({id});
        props.onSelect(id);
        greet('wink');
      }}/>}
    <div className={'scope-canvas stellar '+prefs.layout+(pad?' intent-map':'')} ref={box}
      data-focus-phase={phase} onTouchStartCapture={onPhone?swipe.start:undefined}>
      {dock&&<GraphView {...props} positions={positions} viewportKey={props.scene+':stars:'+plane}
        star={{map,prefs,branch,panel:onPhone?frame:undefined,tidy,full,manual,preview:transferring?undefined:preview,jump,shortcut:pad?.shortcut}}
        onMove={pad&&onPhone?undefined:props.onMove} nodes={nodes} activeNodeId={active} layoutSize={size} miniMap={false} dock={dock}
        onSelect={choose} onMenu={showMenu}/>}
      {swipe.cue && <div className="intent-swipe" style={{top:swipe.cue.top}} data-action={swipe.cue.action}>
        <span>← 接受</span><span>拒绝 →</span>
      </div>}
    </div>
    <div className="map-scope star-tools" data-paged={pages>1||undefined} role="group" aria-label={pad?'预测分支':'星图显示范围'}>
      <span>{pad?'#'+pad.answer.seq+' · '+pad.rows.length+' 个方向':'全部 '+map.places.size+' 项'}</span>
      {!pad&&(manual||props.positions.some(p=>props.nodes[p.nodeId]&&!pins.includes(p)))&&
        <button type="button" aria-pressed={manual} title="查看所有已保存的手动位置，再点恢复自动排布"
          onClick={()=>setRestore(!manual)}>手动位置</button>}
      <div className="map-zoom" ref={setDock}/>
      <MapPages page={page} pages={pages} onPick={paginate} predicted/>
      {!(onPhone&&pad)&&!!map.places.size&&<button type="button" onClick={()=>find(true)}>定位</button>}
      {pad&&<button type="button" onClick={hidePredictions}>看全图</button>}
    </div>
    {menu&&pad&&nodes[menu]&&<Modal title={nodes[menu].title} onClose={()=>present(undefined)}>
      <div className="modal-actions">
        <button className="button secondary" onClick={()=>present(undefined)}>取消</button>
        <button className="button primary" onClick={()=>{present(undefined);choose(menu)}}>
          {menu===parent?.id?'回到原问题':'预览首问'}
        </button>
      </div>
    </Modal>}
  </>;
}
