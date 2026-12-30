import { modeNames, selectAutomation, type AutomationMode } from '../../shared/automation';
import { modelLabel, originOf } from '../../shared/profileTemplate';
import { useTaskPermission } from '../../shared/taskPermission';
import type { ModelSettings } from '../../shared/types';
import type { PredictionActivity } from '../intent/jobs';
import { reviewBudget, useIntentPolicy } from '../intent/preferences';
import { localModel, recipient, useLocalCoach } from '../practice/preferences';
import './automation.css';

const modes: Array<[AutomationMode, string]> = [
  ['focus', '只响应你的操作。可以手动提问、分支、找关系和生题。'],
  ['assist', '回答后提供输入补全。点分支或新思路时再给建议。'],
  ['explore', '可预判分支、提示灵感与验证问题，按需整理节点、分析练习和补题。'],
];

const labels = { chat:'对话补全', first:'分支首问', map:'分支方向', name:'新思路名称', opening:'新思路首问' };

export function AutomationPreferences({ settings, predictions, onIntent, onTasks }: {
  settings: ModelSettings | null; predictions: PredictionActivity[]; onIntent: () => void; onTasks: () => void;
}) {
  const intent = useIntentPolicy(settings);
  const mode = intent.automation;
  const explore = mode === 'explore';
  const coach = useTaskPermission(settings, 'coach');
  const localCoach = useLocalCoach();
  const review = useTaskPermission(settings, 'nodeContext');
  const budget = settings && reviewBudget(settings, settings.version ?? -1);
  const practice = settings?.taskModels?.practice ?? settings;
  const report = settings?.taskModels?.report ?? settings;
  const local = '本机 · Qwen3.5-2B';
  const enabled = [
    intent.chat && '对话补全',
    intent.first && (intent.autoFirst ? '预生成首问' : '点击分支补首问'),
    intent.mapping && (intent.autoMap ? '预生成方向' : '点击分支看方向'),
    intent.name && '新思路名称',
    intent.opening && '新思路首问',
  ].filter(Boolean).join('、');
  const coachTarget = !coach.model && localCoach.enabled && localModel(settings) ? local
    : coach.allowed ? coach.recipient : '';
  return <section className="automation-settings" aria-label="自动化">
    <h3>自动化</h3>
    {predictions.length > 0 && intent.target && <section className="automation-activity" aria-label="意图预测任务">
      <h4>{intent.target.to}{!intent.embedded && ' · API 可能收费'}</h4>
      {predictions.map(item => <div key={item.id}>
        <span>{item.started ? '正在生成' : '等待生成'}{item.parts.map(part => labels[part]).join('、')} · {item.node}</span>
        <button type="button" className="text-button" onClick={item.stop}>{item.started ? '停止预测' : '取消排队'}</button>
      </div>)}
    </section>}
    <p className="panel-description">选择后在本机生效，保留原有开关和授权。恢复使用 API 可能收费。</p>
    <div role="radiogroup" aria-label="自动化模式" className="automation-modes">
      {modes.map(([key, note]) => <label key={key}>
        <input type="radio" name="automation" aria-label={modeNames[key]} aria-describedby={'mode-' + key}
          checked={mode === key} onChange={() => selectAutomation(key)} />
        <span><strong>{modeNames[key]}</strong><small id={'mode-' + key}>{note}</small></span>
      </label>)}
    </div>
    <div className="automation-effective" aria-live="polite">
      <h4>当前生效</h4>
      {mode === 'focus' ? <p>补全、主动建议、节点整理、练习分析和自动补题均已暂停。</p> : <>
        <p><b>补全</b>{enabled && intent.target ? enabled + ' · ' + intent.target.to
          : !intent.target && intent.mode !== 'off' ? '模型未就绪' : '已关闭'}</p>
        {explore && <>
          <p><b>节点整理</b>{budget?.source === 'api' ? review.recipient : budget ? local : '未启用'}</p>
          <p><b>练习分析</b>{coachTarget || '未启用'}</p>
          <p><b>自动补题</b>{practice && recipient(settings)
            ? modelLabel(practice) + ' · ' + originOf(practice.baseUrl) + '，可按组暂停' : '未启用'}</p>
        </>}
        {!explore && <p>暂停灵感、节点整理、练习分析和自动补题。</p>}
      </>}
      <p>{explore && (intent.ideas ? '可提示灵感。' : '灵感已关闭。')}
        {report?.provider !== 'openai' ? 'Big Bang 尚未连接报告模型。'
          : (explore ? '有对照材料时提示 Big Bang。' : '手动打开 Big Bang 可查看对照材料。') + '点击生成才调用报告模型。'}</p>
    </div>
    <div className="automation-links">
      <button type="button" className="text-button" onClick={onIntent}>补全与提示设置 ›</button>
      <button type="button" className="text-button" onClick={onTasks}>模型分配与授权 ›</button>
    </div>
    <p className="panel-description">切换模式会停止当前预测，已发出的请求仍可能收费。点发送键的波形也可停止预测。有记录时，可在左栏「后台任务」查看图解和生题的进度、模型与停止入口。</p>
  </section>;
}
