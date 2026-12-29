import { useMemo, useState } from 'react';
import { Modal } from '../../shared/Modal';
import type { BranchPad } from '../intent/useIntentEngine';
import type { Topic } from './layout';
import { predictionLayout } from './predictionLayout';
import { GraphView } from './GraphView';
import { useMapBox } from './useMapBox';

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
    const side = rect.top - area.top >= 44 ? {bottom:area.bottom-rect.top+6} : {top:rect.bottom-area.top+6};
    setHover({id,size,style:{left,width,...side}});
  };
  const choose = (id:string, click?:React.MouseEvent) => {
    const item = id === parent.id ? undefined : rows.find(row => id === 'intent-' + row.id);
    if (id !== parent.id && !item) return;
    leaveFull();
    pad.pickItem(item, click);
  };
  return <>
    <div className="map-scope intent-map-bar" aria-label="预测分支">
      <span>#{answer.seq}{!!rows.length && ' · '+rows.length+' 个方向'}</span>
      <div className="map-zoom" ref={setDock} />
      {tree.pages > 1 && <div className="scope-pages">
        <button type="button" aria-label="上一组预测" disabled={!tree.page}
          onClick={() => page({focus,index:tree.page-1})}>‹</button>
        <span>{tree.page+1}/{tree.pages}</span>
        <button type="button" aria-label="下一组预测" disabled={tree.page+1 === tree.pages}
          onClick={() => page({focus,index:tree.page+1})}>›</button>
      </div>}
      <button type="button" onClick={showAll}>看全图</button>
    </div>
    <div className="scope-canvas intent-map" ref={box} onPointerOver={point} onPointerLeave={hide}
      onPointerDownCapture={hide} onWheelCapture={hide} onKeyDownCapture={hide}>
      {/* 先测量右栏再挂载。分页变动时让画布只接收新页中的节点和尺寸。 */}
      {dock && <GraphView scene={'intent:'+pad.key+':'+tree.page} slots={tree.slots} freshPrediction={pad.fresh}
        nodes={tree.shown} positions={tree.positions} activeNodeId={tree.shown[selected] ? selected : parent.id}
        layoutSize={size} localTree={tree.across ? 'wide' : 'rows'} dock={dock} onSelect={choose} onMenu={present} />}
      {hover && hover.size === size && tree.shown[hover.id] && pad.shortcut &&
        <span key={hover.id} className="intent-shortcut" role="tooltip" style={hover.style}>{pad.shortcut}</span>}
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
