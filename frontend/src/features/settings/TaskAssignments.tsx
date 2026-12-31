import { useEffect, useRef, useState } from 'react';
import { realModelOnly } from '../../shared/shell';
import { modeNames } from '../../shared/automation';
import { useTaskPermission } from '../../shared/taskPermission';
import { CAPABILITIES, installedRevision, originOf, profileFor, required, TASKS, usesLocalIntent } from '../../shared/profileTemplate';
import type { IntentSource, ModelProfile, ModelProfiles, ModelSettings, ModelTask, TaskAssignments } from '../../shared/types';
import { useIntentPolicy } from '../intent/preferences';
import { useLocalCoach } from '../practice/preferences';
import './taskAssignments.css';

const localId = '@local'; // 模板编号不允许 @，此值只存在于选择框。
const light: ModelTask[] = ['intent', 'nodeContext', 'coach'];
const available = (Object.keys(TASKS) as ModelTask[]).filter(t => t !== 'relation');
const deep = available.filter(t => t !== 'chat' && !light.includes(t));

interface Props {
  state: ModelProfiles;
  settings: ModelSettings;
  busy: boolean;
  focusIntent: boolean;
  onManage: () => void;
  onSave: (id: string, tasks: TaskAssignments, source?: IntentSource) => void;
}

function modelName(p?: ModelProfile) {
  if (!p) return '未连接';
  if (p.provider === 'fake') return realModelOnly ? '未连接' : '离线演示';
  return p.model;
}

/** 编辑期间只展示预期去向。保存时一次提交同一版的默认模型、任务模板和意图来源。 */
export function TaskPanel({ state, settings, busy, focusIntent, onManage, onSave }: Props) {
  const [defaultId, setDefault] = useState(state.defaultId);
  const [tasks, setTasks] = useState(state.tasks);
  const [source, setSource] = useState(state.intentSource);
  const focus = useRef<HTMLSelectElement>(null);
  const review = useTaskPermission(settings, 'nodeContext');
  const coach = useTaskPermission(settings, 'coach');
  const { mode, automation } = useIntentPolicy(settings);
  const localCoach = useLocalCoach();
  const current = { ...state, defaultId, tasks };
  const local = settings.localIntent;
  const originalIntent = usesLocalIntent(settings) ? localId : state.tasks.intent ?? '';
  const embedded = source ? source === 'local' : usesLocalIntent(settings);
  const ready = installedRevision(local);
  const device = local || embedded ? '本机 · Qwen3.5-2B' + (ready ? '' : '（未就绪）') : '本机不可用，跳过';
  const dirty = state.defaultId !== defaultId || source !== state.intentSource ||
    available.some(t => state.tasks[t] !== tasks[t]);
  const currentIntent = profileFor(current, 'intent');
  const toAPI = !embedded && currentIntent?.provider === 'openai' &&
    (usesLocalIntent(settings) || profileFor(state, 'intent')?.id !== currentIntent.id);
  const needsLocal = embedded || !tasks.nodeContext || !tasks.coach;

  useEffect(() => {
    if (!focusIntent) return;
    const frame = requestAnimationFrame(() => {
      focus.current?.focus({ preventScroll:true });
      focus.current?.scrollIntoView({ block:'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIntent]);

  function change(task: ModelTask | undefined, id: string) {
    if (!task) return setDefault(id);
    const next = { ...tasks };
    if (task === 'intent') {
      // 切回原选项时恢复旧设置（包括兼容版的备用连接），无需为此更新版本或权限。
      const restore = id === originalIntent;
      setSource(restore ? state.intentSource : id === localId ? 'local' : 'api');
      if (restore) id = state.tasks.intent ?? '';
    }
    if (id && id !== localId) next[task] = id;
    else delete next[task];
    setTasks(next);
  }

  function row(task?: ModelTask) {
    const name = task ? TASKS[task] : '默认模型';
    const cap = required(task ?? 'chat');
    const selected = task === 'intent' && embedded ? localId : task ? tasks[task] ?? '' : defaultId;
    const available = state.profiles.filter(p => p.capabilities.includes(cap)
      && (p.id === selected || (p.ready && (!(realModelOnly || task === 'nodeContext' || task === 'coach') || p.provider !== 'fake'))));
    const base = current.profiles.find(p => p.id === defaultId);
    const model = task ? profileFor(current, task) : base;
    const follows = task === 'chat' && base?.chatModel ? { ...base, model: base.chatModel }
      : task === 'chat' ? base : profileFor(current, 'chat');
    const fallback = task === 'nodeContext' || task === 'coach' ? device
      : task === 'embedding' ? '关闭，仅用本地词项'
      : (task === 'chat' ? '跟随默认模型' : '跟随对话') + ' · ' + modelName(follows);
    const display = selected && selected !== localId && model?.provider === 'openai' && model.name !== model.model;
    return <div className="task-row" key={task ?? 'default'}>
      <label><span>{name}</span>
        <select aria-label={name} ref={task === 'intent' ? focus : undefined}
          value={selected} onChange={event => change(task, event.currentTarget.value)}>
          {task === 'intent' && (local || embedded) && <option value={localId}>{device}</option>}
          {task && <option value="">{fallback}</option>}
          {available.map(p => <option key={p.id} value={p.id} disabled={!p.ready || (realModelOnly && p.provider === 'fake')}>
            {p.name}{realModelOnly && p.provider === 'fake' ? '（未连接）' : !p.ready && '（缺少密钥）'}
          </option>)}
        </select>
      </label>
      {display && <small className="task-effective">{model.model}</small>}
      {!selected && model && !model.capabilities.includes(cap) && <small className="error-text">当前对话模型缺少{CAPABILITIES[cap]}能力</small>}
      {task === 'intent' && toAPI && <p className="task-warning">保存后，补全与虚节点将使用 {currentIntent.model} · {originOf(currentIntent.baseUrl)}，可能联网并产生费用。</p>}
      {task === 'nodeContext' && tasks.nodeContext && !dirty && <div className="task-permission">
        <button type="button" role="switch" className="intent-switch" disabled={!review.recipient || (mode !== 'auto' && !review.allowed)}
          aria-checked={review.allowed} onClick={review.toggle}>允许 API 整理节点<span aria-hidden="true" /></button>
        <p>{mode === 'auto' ? '每轮最多另调用一次' : '开启自动补全后可使用'} {review.recipient || '指定 API'}，发送本轮问答、获准的分叉背景和笔记，可能收费。</p>
      </div>}
      {task === 'coach' && !dirty && (coach.model ? <div className="task-permission">
        <button type="button" role="switch" className="intent-switch" disabled={!coach.recipient}
          aria-checked={coach.allowed} onClick={coach.toggle}>允许 API 分析与调序<span aria-hidden="true" /></button>
        <p>每答满 3 题，按需向 {coach.recipient || '指定 API'} 发送本组近期题干、考点、已选项、提示状态和候选题，最多一次，可能收费。</p>
      </div> : local?.selected && <button className="intent-switch" role="switch" type="button"
        aria-checked={localCoach.enabled} onClick={localCoach.toggle}>本机分析与调序<span aria-hidden="true" /></button>)}
    </div>;
  }
  const targets = new Set(available
    .filter(t => t !== 'intent' || !embedded).map(t => profileFor(current,t))
    .filter(p => p?.provider === 'openai').map(p => originOf(p!.baseUrl)));
  return <form className="task-assignments" onSubmit={event => {
    event.preventDefault();
    if (dirty && !busy && !state.locked) onSave(defaultId, tasks, source);
  }}>
    <div className="task-heading">
      <h3>轻量任务</h3>
      {local && needsLocal && <button type="button" className="text-button" onClick={onManage}>管理本机模型 ›</button>}
    </div>
    {automation !== 'explore' && <p className="panel-description">
      {modeNames[automation]}下，{automation === 'focus' ? '意图识别、' : ''}节点整理、练习分析和自动补题暂停。可提前调整模型和授权。
    </p>}
    <fieldset className="task-group" aria-label="轻量任务" disabled={busy || state.locked}>
      {light.map(row)}
    </fieldset>
    {dirty && (tasks.coach || tasks.nodeContext) && <p className="panel-description">
      保存后需在对应任务下单独允许 API 自动调用。
    </p>}
    <h3>深度任务</h3>
    <fieldset className="task-group" aria-label="深度任务" disabled={busy || state.locked}>
      {row()}{row('chat')}{deep.map(row)}
    </fieldset>
    {!!targets.size && <p className="panel-description">执行任务时会向所选地址发送相关材料，可能收费。{[...targets].join('、')}</p>}
    {dirty && <div className="task-save">
      <button type="button" className="text-button" disabled={busy} onClick={() => {
        setDefault(state.defaultId); setTasks(state.tasks); setSource(state.intentSource);
      }}>还原</button>
      <button className="button primary" disabled={busy || state.locked}>{busy ? '保存中…' : '保存分配'}</button>
    </div>}
  </form>;
}
