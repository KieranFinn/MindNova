import { preferences } from '../../shared/preferences.ts';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard.ts';

/** 只改变容器尺寸。ResizeObserver 让原渲染器更新像素，不重建场景或时间轴。 */
export function bindHeight(handle:HTMLElement,stage:HTMLElement,pane?:string) {
  const key=pane?'mindnova.stage.height.'+pane:undefined;
  const doc=stage.ownerDocument;
  const max=()=>Math.max(260,Math.floor((doc.defaultView?.innerHeight??800)*.9));
  let drag:{pointer:number;y:number;height:number}|undefined;
  let manual=key?Number(preferences.getItem(key)):0;
  const update=()=>{
    const h=manual ? Math.min(max(),Math.max(200,manual)) : 0;
    stage.style.height=h?h+'px':'';
    stage.style.minHeight=h?'0':'';
    handle.setAttribute('aria-valuemax',String(max()));
    handle.setAttribute('aria-valuenow',String(h||stage.offsetHeight));
    handle.setAttribute('aria-valuetext',(h?h+' 像素':'自动高度'));
  };
  const save=()=>{
    if(!key)return;
    if(manual)preferences.setItem(key,String(manual));
    else preferences.removeItem(key);
  };
  const resize=(n:number)=>{manual=Math.min(max(),Math.max(200,Math.round(n)));update();};
  const reset=()=>{manual=0;update();save();};
  handle.title='拖动调整画布高度 · 双击还原';
  handle.setAttribute('role','separator');
  handle.setAttribute('aria-label','画布高度');
  handle.setAttribute('aria-orientation','horizontal');
  handle.setAttribute('aria-valuemin','200');
  handle.tabIndex=0;
  handle.ondblclick=reset;
  handle.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    drag={pointer:e.pointerId,y:e.clientY,height:stage.offsetHeight};
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  handle.onpointermove=e=>{if(drag?.pointer===e.pointerId)resize(drag.height+e.clientY-drag.y);};
  handle.onpointerup=handle.onlostpointercapture=handle.onpointercancel=e=>{
    if(drag?.pointer===e.pointerId){drag=undefined;save();}
  };
  handle.onkeydown=e=>{
    if(isComposingKey(e))return;
    if(e.key==='Home'||isSubmitKey(e))reset();
    else if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      resize(stage.offsetHeight+(e.key==='ArrowUp'?-1:1)*(e.shiftKey?64:16));
      save();
    }else return;
    e.preventDefault();
  };
  update();
  doc.defaultView?.addEventListener('resize',update);
  return ()=>{
    doc.defaultView?.removeEventListener('resize',update);
    handle.onpointerup=handle.onlostpointercapture=handle.onpointercancel=handle.onpointerdown=handle.onpointermove=null;
    handle.onkeydown=handle.ondblclick=null;
    stage.style.height=stage.style.minHeight='';
  };
}
