import { add, button, title } from './elements.ts';
import { isSubmitKey } from '../../shared/keyboard.ts';
import type { FigureSpec, Model, Params, View } from './contract.ts';
import type { Player } from './player.ts';
import { controlRange } from './execution.ts';
import { inputSeries } from './machine.ts';
import { visibleControls } from './state.ts';

type Current = () => Player|undefined;

function bindParts(tools:HTMLElement, spec:Model, player:Current) {
  tools.replaceChildren();
  const parts=add(tools,'select');
  title(parts,'选择部件');
  parts.onchange=()=>player()?.inspect(Number(parts.value));
  function option(i:number,name:string) {
    const el=add(parts,'option','',name);
    el.value=String(i);
    return el;
  }
  option(-1,'全部部件');
  spec.objects.forEach((item,i)=>{ if (item.name) option(i,item.name); });
  const focus=button(tools,'定位部件',()=>player()?.center());
  const labels=button(tools,'隐藏标注',()=>player()?.labels());
  add(tools,'span','scene-hint','拖动旋转 · ⇧ 拖动平移 · 双指缩放');
  const reset=button(tools,'重置',()=>player()?.reset(),'scene-reset');
  let temporary:HTMLOptionElement|undefined, selected:number|undefined;
  return (view:View, disabled:boolean)=>{
    if (selected!==view.selected) {
      selected=view.selected;
      temporary?.remove();
      const current=spec.objects[selected];
      temporary=current && !current.name ? option(selected,current.id) : undefined;
      parts.value=current ? String(selected) : '-1';
      focus.hidden=!current;
    }
    const text=view.labels===0?'显示标注':'隐藏标注';
    if (labels.textContent!==text) labels.textContent=text;
    if (parts.disabled!==disabled) parts.disabled=focus.disabled=labels.disabled=reset.disabled=disabled;
  };
}

/** 内嵌图和独立文件使用相同的输入、取整和失焦规则。播放和读数更新不打断数字编辑。 */
export function bindParameters(group:HTMLFieldSetElement, tools:HTMLElement|null, spec:FigureSpec, player:Current) {
  const parts=spec.kind==='scene' && tools ? bindParts(tools,spec,player) : undefined;
  const page=group.ownerDocument;
  group.replaceChildren();
  group.setAttribute('aria-label','调节图示参数');
  const notice=add(group,'span','figure-input-note');
  notice.setAttribute('role','status');
  notice.hidden=true;
  const report=(message?:string)=>{
    notice.hidden=!message;
    notice.textContent=message??'';
  };
  let list:HTMLInputElement|undefined;
  if(spec.logic?.series){
    const box=add(group,'label','figure-series');
    const hint=spec.logic.ordered?'升序数列':'数列';
    add(box,'span','',hint);
    const input=add(box,'input');
    list=input; input.type='text'; input.maxLength=480; title(input,hint);
    input.placeholder='用逗号或空格分隔，回车更新';
    input.onkeydown=e=>{if(isSubmitKey(e))input.blur();};
    input.onchange=()=>{
      const clean=input.value.trim().replace(/^\[|\]$/g,'').trim();
      const values=clean?clean.replace(/\s*[,，、]\s*/g,',').split(/,|\s+/).map(x=>x?Number(x):NaN):[];
      const error=player()?.series(values);
      report(error);
      input.setAttribute('aria-invalid',String(!!error));
      if(!error)input.value=values.join(', ');
    };
  }
  const fields=visibleControls(spec).map(c=>{
    const box=add(group,'div','figure-option');
    if (c.hint) box.title=c.hint;
    add(box,'span','',c.label+(c.unit?' '+c.unit:''));
    if(c.options){
      const menu=add(box,'select');
      title(menu,c.label);
      c.options.forEach((option,i)=>{add(menu,'option','',option).value=String(i);});
      menu.onchange=()=>{
        const owner=player();
        report(owner?.parameter(c.key,Number(menu.value)));
        if(owner)menu.value=String(owner.current().params[c.key]);
      };
      return (next:Params)=>{menu.value=String(next[c.key]);};
    }
    function input(type:'range'|'number', name:string) {
      const el=add(box,'input');
      el.type=type;
      title(el,name);
      el.min=String(c.min);
      el.max=String(c.max);
      el.step=String(c.step);
      return el;
    }
    const slider=input('range',c.label);
    const field=input('number',c.label+'数值');
    field.inputMode='decimal';
    let pending:Params|undefined;
    const apply=(n:number)=>{
      const owner=player();
      const error=owner?.parameter(c.key,n);
      report(error);
      if(error && owner)slider.value=String(owner.current().params[c.key]);
    };
    slider.oninput=()=>player()?.slide(c.key,slider.valueAsNumber,error=>{
      report(error);
      const owner=player();
      if(error && owner)slider.value=String(owner.current().params[c.key]);
    });
    slider.onchange=()=>player()?.finishInput();
    field.oninput=()=>{
      const owner=player(), n=field.valueAsNumber;
      pending=undefined;
      if (n>=Number(field.min) && n<=Number(field.max)) apply(n);
      else if (Number.isFinite(n)) pending=owner?.current().params;
    };
    field.onblur=()=>{
      const owner=player();
      // 有效输入已经生效。越界草稿只在同一次编辑中取边界值，不能覆盖较新的重置或恢复。
      if (owner && !group.disabled && pending!==undefined && owner.current().params===pending) {
        apply(field.valueAsNumber);
      }
      pending=undefined;
      field.value=String(owner?.current().params[c.key] ?? slider.valueAsNumber);
    };
    field.onkeydown=event=>{ if (isSubmitKey(event)) field.blur(); };
    return (next:Params)=>{
      const value=next[c.key];
      if (c.range==='series') {
        const bounds=controlRange(c,inputSeries(next)??spec.logic?.series);
        slider.min=field.min=String(bounds.min);
        slider.max=field.max=String(bounds.max);
      }
      if (pending!==next || group.disabled) pending=undefined;
      if (slider.valueAsNumber!==value) slider.value=String(value);
      if (page.activeElement!==field && field.valueAsNumber!==value) field.value=String(value);
    };
  });
  group.hidden=!fields.length && !list;
  group.append(notice);
  let previous:Params|undefined;
  return (values:Params,view:View,disabled:boolean)=>{
    parts?.(view,disabled);
    if (previous===values && group.disabled===disabled) return;
    if(previous!==values)report();
    if(list && page.activeElement!==list){
      list.value=(inputSeries(values)??spec.logic!.series!).join(', ');
      list.removeAttribute('aria-invalid');
    }
    previous=values;
    if (group.disabled!==disabled) group.disabled=disabled;
    for (const update of fields) update(values);
  };
}
