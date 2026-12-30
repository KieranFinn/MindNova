import type { ModelSettings } from '../../shared/types';
import { modeNames } from '../../shared/automation';
import {
  choices, selectIntent, setIntentOption, strategies, useIntentOption, useIntentPolicy, type Choice,
} from '../intent/preferences';
import { useTaskPermission } from '../../shared/taskPermission';
import { LightPreferences } from './LightPreferences';
import './intentPreferences.css';

function Switch({ option, label, disabled = false }: {
  option: 'light' | 'ideas'; label: string; disabled?: boolean;
}) {
  const enabled = useIntentOption(option);
  return <button type="button" role="switch" className="intent-switch" disabled={disabled}
    aria-checked={enabled} onClick={() => setIntentOption(option, !enabled)}>
    {label}<span aria-hidden="true" />
  </button>;
}

const auto = ['auto','自动'] as const;
const off = ['off','关闭'] as const;
const click = ['click','点击时'] as const;
const pre = ['auto','自动预生成'] as const;
const strategiesText = {
  save:'优先短任务，减少后台上下文。',
  balanced:'按需分配上下文，优先响应手动操作。',
  active:'给复杂问题更多资源，仍遵守触发设置。',
};

export function IntentPreferences({ settings, onTasks, onAutomation }: {
  settings: ModelSettings | null; onTasks: () => void; onAutomation: () => void;
}) {
  const { configured: c, mode, automation, target, embedded, chat, first, mapping, autoFirst, autoMap, resources, backgroundWindow, change } = useIntentPolicy(settings);
  const review = useTaskPermission(settings, 'nodeContext');
  const model = settings?.taskModels?.intent ?? settings;
  const current = embedded ? '本机 · Qwen3.5-2B' + (target ? '' : '（未就绪）')
    : model?.provider === 'openai' ? 'API · ' + model.model : '尚未连接';
  const only = mode === 'branch';
  const disabled = mode === 'off';
  const automatic = chat || autoFirst || autoMap;
  const extra = (first && !autoFirst) || (mapping && !autoMap);
  const branch = only ? [click,off] : [pre,click,off];
  function field(label: string, key: Choice, options: ReadonlyArray<readonly [string, string]>, locked = false) {
    const resource = ['window','parallel','idle','memory'].includes(key);
    return <label className="intent-field-setting">
      {label}
      <select value={c[key]} onChange={e => change(key, e.target.value)}
        disabled={locked || (!resource && disabled)} aria-label={label}>
        {options.map(([value,text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>;
  }

  return <section className="intent-settings" aria-label="意图识别">
    <button type="button" className="intent-assignment" onClick={onTasks}
      aria-label={'当前模型 ' + current + '，前往任务分配'}>
      <span>当前模型</span><strong>{current}</strong><span aria-hidden="true">›</span>
    </button>
    {automation !== 'explore' && <p className="panel-description">
      <button type="button" className="text-button" onClick={onAutomation}>{modeNames[automation]} ›</button>
      {automation === 'focus' ? '补全和预测均已暂停。' : '分支建议仅在点击时生成，暂停灵感、新思路首问和节点整理。'}
      下方选项仍可修改并保留。
    </p>}
    <fieldset className="choice-group" aria-label="意图建议">
      <legend>补全功能</legend>
      {choices.map(({ id, label }) => <label className="choice" key={id}>
        <input type="radio" name="intent" checked={id === mode} onChange={() => selectIntent(id)} />
        {id === 'auto' ? '开启' : label}
      </label>)}
    </fieldset>
    <p className="panel-description">
      {disabled || automation === 'focus' ? '自动预测已关闭，仍可手动提问和创建分支。'
        : !target ? embedded ? '本机模型未就绪，预测已暂停。' : '选择可用的推理模型后生效。'
        : <>
          {automatic && '回答完成后最多一次。'}{extra ? '分支时按需合并，最多一次。' : (first || mapping) && '优先使用预生成结果。'}
          {!automatic && !extra && '聊天和分支预测已暂停。'}
          {embedded ? '只在本机处理。' : <>交给「{target.to}」处理，可能收费。</>}
          {automation === 'explore' && review.allowed && !only && automatic && '另已允许 ' + review.recipient + ' 整理节点，每轮最多 1 次，可能收费。'}
        </>}
    </p>
    <fieldset className="choice-group" aria-label="运行策略">
      <legend>运行策略</legend>
      {strategies.map(({id,label}) => <label className="choice" key={id}>
        <input type="radio" name="strategy" checked={id === c.strategy} onChange={() => change('strategy',id)} />{label}
      </label>)}
    </fieldset>
    <p className="panel-description">{strategiesText[c.strategy]}</p>
    <details className="intent-options">
      <summary>高级设置</summary>
      <div className="intent-options-body">
        <h4>补全时机</h4>
        {field('当前对话补全','chat',[auto,off],only)}
        {field('分支首问补全','first',branch)}
        {field('子节点方向预测','map',branch)}
        <p>每个虚节点自带一条首问。划词分支只在点击时预测。</p>
        {field('新思路名称补全','name',[click,off],only)}
        {field('新思路首问补全','opening',[auto,off],only)}
        <p>{only ? '仅分支模式下，点击分支才会预测。' : '名称可参考本节点最近的获准问答和进展，首问按新名称和获准的节点笔记生成。不继承其他分支对话。'}
          {!embedded && '两项新思路补全各最多调用一次 API，开启后可能收费。'}</p>
        <Switch option="ideas" label="灵感胶囊虚影" disabled={mode !== 'auto' || c.chat === 'off'} />
        <p>预测只使用已提交的问答、选区及允许的前文，不读取未发送的草稿。</p>
        <h4>资源上限</h4>
        {field('最大上下文','window',[auto,...[4,8,16,...!embedded ? [] : c.memory === '3' ? [32] : [32,64,128]].map(k=>[String(k*1024), k+'K'] as const)])}
        {field('最大并发','parallel',[auto,['1','1'],...embedded ? [] : [['2','2'] as const]])}
        {(embedded || settings?.localIntent?.selected) && <>
          {field('内存预算','memory',[['3','3 GB'],['4','4 GB']])}
          {field('空闲卸载','idle',[auto,...[1,5,10,15].map(n=>[String(n*60), n+' 分钟'] as const)])}
        </>}
        {field('虚节点数量','limit',[['unlimited','不限'],...[2,4,8].map(n=>[String(n),'生成至多 '+n+' 个节点'] as const)])}
        <p>{embedded
          ? '后台最多 ' + backgroundWindow/1024 + 'K，点击分支最多 ' + resources.window/1024 + 'K。单份模型按优先级排队，空闲约 ' + resources.idleSeconds/60 + ' 分钟卸载。'
          : '同时受 API 模板预算限制。优先合并请求，缓存命中不再调用模型。'}</p>
        <p>{c.limit === 'unlimited' ? '按内容决定数量，仍受单次输出预算限制。' : '没有合适的方向时可以不生成。'}新设置从下次预测生效。</p>
        {embedded && resources.window >= 65536 && <p>超长输入可能需要几分钟。选「自动」可缩短日常等待。</p>}
        <h4>状态提示</h4>
        <Switch option="light" label="发送键呼吸灯" />
        <p>点波形可停止预测。关闭灯效仍能补全。系统开启减弱动态效果后使用静态光环。</p>
      </div>
    </details>
    <LightPreferences/>
  </section>;
}
