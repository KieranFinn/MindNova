import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { chooseFont, currentFont, importFont, readCatalog, removeFont, watchFonts } from '../../shared/typeface';

export function FontPreferences() {
  const {active,files,system,busy,message}=useSyncExternalStore(watchFonts,currentFont);
  const file=useRef<HTMLInputElement>(null);
  const [remove,setRemove]=useState('');
  useEffect(()=>{
    void readCatalog();
    const field=file.current!;
    const clear=()=>field.removeAttribute('data-picking-font');
    field.addEventListener('cancel',clear);
    return ()=>field.removeEventListener('cancel',clear);
  },[]);
  const chosen=files.find(f=>f.id===active);
  const known=!active || chosen || system.some(f=>f.id===active);
  function pick(id:string) { setRemove(''); void chooseFont(id); }
  return <fieldset className="choice-group font-preferences" disabled={busy}>
    <legend>全局字体</legend>
    <div className="font-picker">
      <select aria-label="全局字体" value={active} onChange={e=>pick(e.currentTarget.value)}>
        <option value="">默认字体</option>
        {!known && <option value={active}>{active.startsWith('system-')?active.slice(7):'已添加的字体'}</option>}
        {!!files.length && <optgroup label="我添加的字体">
          {files.map(f=><option key={f.id} value={f.id}>{f.title}</option>)}
        </optgroup>}
        {!!system.length && <optgroup label="Mac 字体">
          {system.map(f=><option key={f.id} value={f.id}>{f.title}</option>)}
        </optgroup>}
      </select>
      <button className="button secondary" type="button" onClick={()=>{
        setRemove('');
        const field=file.current!;
        field.setAttribute('data-picking-font','');
        field.click();
      }}>添加字体</button>
      <input ref={file} type="file" hidden accept=".ttf,.otf,.woff,.woff2" aria-label="选择本机字体文件"
        onChange={e=>{
          const field=e.currentTarget, chosenFile=field.files?.[0];
          field.removeAttribute('data-picking-font');
          field.value='';
          if (chosenFile) void importFont(chosenFile);
        }}/>
    </div>
    <p className="font-specimen">在好奇中发现联系 · MindNova 123</p>
    <div className="font-tools">
      <span>TTF、OTF、WOFF、WOFF2 · 仅存本机</span>
      {active && <button type="button" className="text-button" onClick={()=>pick('')}>恢复默认</button>}
      {chosen && remove!==active && <button className="text-button" type="button"
        onClick={()=>setRemove(active)}>移除字体</button>}
      {chosen && remove===active && <div className="font-remove">
        <span>只移除应用内副本，保留原文件。</span>
        <button className="text-button" type="button" onClick={()=>setRemove('')}>取消</button>
        <button className="text-button" type="button" onClick={()=>{setRemove('');void removeFont(chosen);}}>确认移除</button>
      </div>}
    </div>
    {(message || busy) && <div className="panel-description" role="status">{busy?'正在加载字体…':message}</div>}
  </fieldset>;
}
