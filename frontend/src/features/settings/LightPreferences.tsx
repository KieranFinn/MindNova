import { useState } from 'react';
import { ActionIcon, Ring } from '../conversation/ComposerAction';
import { EdgeGlow } from '../intent/SideLights';
import { drift, edge, lightStyle, palette, setLight, stages, useLights, type Light, type Stage } from '../intent/lights';
import { useIntentOption } from '../intent/preferences';
import './lightPreferences.css';

function LightEditor({defaultColor}:{defaultColor:string}) {
  const [stage, select] = useState<Stage>('left');
  const [version, replay] = useState(0);
  const item = useLights()[stage];
  const isEdge = edge(stage);
  const master = useIntentOption('light');
  const custom = item.color.startsWith('#');
  const change = (patch?:Partial<Light>) => {
    setLight(stage,patch);
    replay(n=>n+1);
  };
  const slider = (label:string, field:'ms'|'strength'|'length', min:number, max:number, step:number) =>
    <label className="lamp-range">
      {label}
      <input type="range" aria-label={label} min={min} max={max} step={step} value={item[field]}
        onChange={e=>change({[field]:e.target.valueAsNumber})} />
      <output>{item[field]}{field==='ms' ? ' ms' : '%'}</output>
    </label>;
  return <div className="intent-options-body light-editor">
    <label className="intent-field-setting">提示场景
      <select aria-label="提示场景" value={stage} onChange={e=>{select(e.target.value as Stage); replay(n=>n+1);}}>
        <optgroup label="侧栏收起时">
          {(['left','right'] as const).map(s=><option key={s} value={s}>{stages[s]}</option>)}
        </optgroup>
        <optgroup label="发送键">
          {(Object.keys(stages) as Stage[]).filter(s=>!edge(s)).map(s=><option key={s} value={s}>{stages[s]}</option>)}
        </optgroup>
      </select>
    </label>
    <button type="button" role="switch" className="intent-switch" aria-checked={item.enabled}
      onClick={()=>change({enabled:!item.enabled})}>启用此光效<span aria-hidden="true" /></button>
    {item.enabled && <>
      <button type="button" className="lamp-preview" aria-label="预览光效" onClick={()=>replay(n=>n+1)}>
        {isEdge ? <EdgeGlow key={stage+version} side={stage} light={item}/> :
          <span className="composer-action" data-signal={drift(stage)?'off':stage}>
            <Ring key={stage+version} stage={stage} light={item}/>
            <span className="send-button" aria-hidden="true" data-disabled={stage === 'failed' || undefined}>
              <ActionIcon action={stage === 'answering' ? 'stop' : 'send'} />
            </span>
          </span>}
        <span>{stages[stage]}</span><span className="lamp-repeat">↻ 重播</span>
      </button>
      {!isEdge && !master && <p>发送键呼吸灯已关闭。可以在这里预览，开启总开关后生效。</p>}
      <div className="intent-field-setting">
        <span>颜色</span>
        <div className="lamp-tone" style={lightStyle(item)}>
          <label className="lamp-swatch">
            <input type="color" aria-label="自选颜色" value={custom ? item.color : defaultColor}
              onChange={e=>change({color:e.target.value})} />
          </label>
          <select aria-label="光效颜色" value={custom?'custom':item.color}
            onChange={e=>change({color:e.target.value==='custom'?defaultColor:e.target.value})}>
            {Object.entries(palette).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            <option value="custom">自定义{custom?' · '+item.color:''}</option>
          </select>
        </div>
      </div>
      <label className="intent-field-setting">动效
        <select aria-label="动效" value={item.motion} onChange={e=>change({motion:e.target.value as Light['motion']})}>
          <option value="pulse">{isEdge?'向两端扩散':drift(stage)?'双脉冲':'亮起后收拢'}</option>
          <option value="breath">{isEdge || drift(stage) ? '渐亮渐暗' : '循环呼吸'}</option>
          <option value="steady">静态</option>
        </select>
      </label>
      {slider('亮度','strength',10,100,5)}
      {(isEdge || drift(stage) || item.motion!=='steady') &&
        slider(!isEdge && !drift(stage) && item.motion==='breath'?'呼吸周期':'持续时间','ms',400,5000,100)}
      {isEdge && slider('光带长度','length',20,95,5)}
    </>}
    <div className="lamp-foot"><p>仅本机保存，预览不调用模型。</p>
      <button type="button" className="text-button" onClick={()=>change()}>恢复本项默认</button>
    </div>
  </div>;
}

export function LightPreferences() {
  const [defaultColor, setDefaultColor] = useState<string>();
  return <details className="intent-options light-preferences" onToggle={({currentTarget:panel})=>{
    setDefaultColor(panel.open ? getComputedStyle(panel).getPropertyValue('--lamp-custom-default').trim() : undefined);
  }}>
    <summary>自定义光效</summary>
    {defaultColor && <LightEditor defaultColor={defaultColor}/>}
  </details>;
}
