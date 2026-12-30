import { useMemo, useState } from 'react';
import { Modal } from '../../shared/Modal';
import type { BranchPad } from '../intent/useIntentEngine';
import type { Topic } from './layout';
import { predictionLayout } from './predictionLayout';
import { GraphView } from './GraphView';
import { useMapBox } from './useMapBox';
import { useDirectionSwipe } from './useDirectionSwipe';
import { MapPages } from './MapPages';
import { chooseBranch } from '../companion/roam';

/** 候选只参与预览。明确创建时由分支输入框共用的流程写入。 */
export function IntentMap({ parent, pad, full, leaveFull, showAll }: {
  parent:Topic; pad:BranchPad; full:boolean; leaveFull:()=>void; showAll:()=>void;
}) {
  const { box, size, dock, setDock } = useMapBox(true,full);
  const [menu, present] = useState<string>();
  const [manual, page] = useState<{focus:number; index:number}>();
  const [hover, setHover] = useState<{ id:string; size:typeof size; style:React.CSSProperties }>();
  const { answer, rows, pick, focus } = pad;
  const ids = JSON.stringify(rows.map(r=>[r.id,r.title]));
  const root = useMemo<Topic>(()=>({...parent, sources:[],parentId:null,placement:'main'}),[parent]);
  const topics = useMemo(() => rows.map<Topic>((row,i)=>({
    id:'intent-'+row.id, title:row.title, virtual:true, predicted:true, parentId:parent.id, placement:'main',
    sources:[{ sourceId:parent.id, kind:'branch', through:answer.id }], createdAt:String(i).padStart(3,'0'),
    lockedBy:null, rounds:0,
  })),[parent.id,ids,answer.id]);
  const index = pick ? rows.indexOf(pick) : -1;
  const selected = index < 0 ? parent.id : topics[index].id;
  const chosen = manual?.focus === focus ? manual.index : undefined;
  const tree = useMemo(()=>predictionLayout(root,topics,size,pad.limit,index,chosen),[root,topics,size,pad.limit,index,chosen]);
  const hide = () => setHover(undefined);
  const point = (event:React.PointerEvent<HTMLDivElement>) => {
    const card = (event.target as Element).closest<HTMLElement>('[data-predicted]');
    const id = card?.dataset.predicted;
    if (!card || !id || event.buttons || event.pointerType === 'touch') return hide();
    if (hover?.id === id && hover.size === size) return;
    const area = event.currentTarget.getBoundingClientRect(), rect = card.getBoundingClientRect();
    const width = Math.min(166,area.width - 8);
    const left = Math.max(4,Math.min(area.width-width-4,rect.left-area.left+(rect.width-width)/2));
    const side = rect.top - area.top >= 62 ? {bottom:area.bottom-rect.top+6} : {top:rect.bottom-area.top+6};
    setHover({id,size,style:{left,width,...side}});
  };
  const direction = (id:string) => id === parent.id ? undefined : rows.find(row => id === 'intent-' + row.id);
  const scope = pad.readyForShortcut && !menu ? JSON.stringify([pad.key,ids,tree.page,full]) : undefined;
  const swipe = useDirectionSwipe(scope,(id,action)=>{
    const item = direction(id);
    if (!item || !tree.shown[id] || !scope) return;
    if (action==='accept') {
      leaveFull();
      chooseBranch('node:'+id);
    }
    pad.applyDirection(item,action);
  });
  const choose = (id:string, click?:React.MouseEvent) => {
    const item = direction(id);
    if (id !== parent.id && !item) return;
    leaveFull();
    if (item) chooseBranch('node:'+id);
    pad.pickItem(item, click);
  };
  return <>
    <div className="map-scope intent-map-bar" data-paged={tree.pages > 1 || undefined} aria-label="预测分支">
      <span>#{answer.seq}{!!rows.length && ' · '+rows.length+' 个方向'}</span>
      <div className="map-zoom" ref={setDock} />
      <MapPages page={tree.page} pages={tree.pages} onPick={index => page({focus,index})} predicted />
      <button type="button" onClick={showAll}>看全图</button>
    </div>
    <div className="scope-canvas intent-map" ref={box} onPointerOver={point} onPointerLeave={hide}
      onPointerDownCapture={hide} onTouchStartCapture={swipe.start} onWheelCapture={hide} onKeyDownCapture={hide}>
      {/* 先测量右栏再挂载。分页变动时让画布只接收新页中的节点和尺寸。 */}
      {dock && <GraphView scene={'intent:'+pad.key+':'+tree.page} slots={tree.slots} freshPrediction={pad.fresh}
        nodes={tree.shown} positions={tree.positions} activeNodeId={tree.shown[selected] ? selected : parent.id}
        layoutSize={size} localTree={tree.across ? 'wide' : 'rows'} dock={dock} onSelect={choose}
        onMenu={(id,_,click) => { if (!pad.rejectItem(direction(id),click)) present(id); }} />}
      {hover && hover.size === size && tree.shown[hover.id] && pad.shortcut &&
        <span key={hover.id} className="intent-shortcut" role="tooltip" style={hover.style}>{pad.shortcut}</span>}
      {swipe.cue && <div className="intent-swipe" style={{top:swipe.cue.top}} data-action={swipe.cue.action}>
        <span>← 接受</span><span>拒绝 →</span>
      </div>}
    </div>
    {menu && tree.shown[menu] && <Modal title={tree.shown[menu].title} onClose={() => present(undefined)}>
      <div className="modal-actions">
        <button className="button secondary" onClick={() => present(undefined)}>取消</button>
        <button className="button primary" onClick={() => { present(undefined); choose(menu); }}>
          {menu === parent.id ? '回到原问题' : '预览首问'}
        </button>
      </div>
    </Modal>}
  </>;
}
