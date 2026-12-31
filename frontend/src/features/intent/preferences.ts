import { useMemo, useSyncExternalStore } from 'react';
import { automationMode, useAutomation } from '../../shared/automation';
import { permits } from '../../shared/taskPermission';
import { preferences } from '../../shared/preferences';
import { installedRevision, localAddress, modelLabel, originOf, usesLocalIntent } from '../../shared/profileTemplate';
import type { ConversationNode, ModelSettings } from '../../shared/types';
import { ready } from '../inspiration/interval';

const KEY = 'mindnova.intent.mode';
type IntentOption = 'light' | 'question' | 'directions' | 'ideas';
export const choices = [{id:'auto',label:'聊天与分支'}, {id:'branch',label:'仅分支'}, {id:'off',label:'关闭'}] as const;
type Value = typeof choices[number]['id'];
const watches = new Set<() => void>();
function subscribe(watch: () => void) {
  watches.add(watch);
  window.addEventListener('storage', watch);
  return () => {
    watches.delete(watch);
    window.removeEventListener('storage',watch);
  };
}
function saved(): Value {
  const value = preferences.getItem(KEY);
  return value === 'off' || value === 'branch' ? value : 'auto';
}
function useIntentSetting() {
  return useSyncExternalStore(subscribe, saved);
}
export function selectIntent(value: Value) {
  preferences.setItem(KEY,value);
  for (const watch of watches) watch();
}

/** 分开订阅。切换灯效不会重建预测任务或清空缓存。未设置时沿用原有能力。 */
export function useIntentOption(option: IntentOption) {
  return useSyncExternalStore(subscribe, () => preferences.getItem('mindnova.intent.' + option) !== 'off');
}

export function setIntentOption(option: IntentOption, enabled: boolean) {
  preferences.setItem('mindnova.intent.' + option, enabled ? 'on' : 'off');
  for (const watch of watches) watch();
}

export function branchPlan(question: boolean, directions: boolean) {
  if (question && directions) return '首问和方向一起生成，已有结果直接复用，最多 1 次。';
  if (question) return '分支时只预测首问，最多 1 次。';
  if (directions) return '分支时只预测图谱方向，最多 1 次。';
  return '分支时不预测。';
}

export const strategies = [{id:'save', label:'节省'}, {id:'balanced', label:'均衡'}, {id:'active', label:'积极'}] as const;
type Trigger = 'auto' | 'click' | 'off';
const options = {
  strategy: ['balanced', 'save', 'active'], chat:['auto','off'], first:['click','auto','off'],
  map:['click','auto','off'], name:['click','off'], opening:['auto','off'],
  window: ['auto','4096','8192','16384','32768','65536','131072'],
  parallel:['auto','1','2'], memory:['4','3'], idle:['auto','60','300','600','900'],
  limit:['4','2','8','unlimited'],
} as const;
export type Choice = keyof typeof options;
type Prefs = { [K in Choice]: typeof options[K][number] };
const PATH = 'mindnova.intent.policy.v1';
const snapshot = () => preferences.getItem(PATH);
export const localResources = (settings:ModelSettings) =>
  policy(settings,'auto',snapshot(),false,false,false).resources;
function read(raw: string | null): Record<string, string> {
  try {
    const data = JSON.parse(raw || '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* 行为设置损坏不启用后台预生成。 */ }
  return {};
}

// 功能随人走，允许后台发送和新思路收费的选择只对用户当时确认的接收方生效。
function policy(settings: ModelSettings | null, mode: Value, raw: string | null,
  question: boolean, directions: boolean, ideas: boolean, automation = automationMode()) {
  const target = recipient(settings);
  const embedded = usesLocalIntent(settings);
  const recipientKey = embedded ? 'embedded' : JSON.stringify([target?.to,settings?.version]);
  // 旧版新思路授权仅限标题，不能据此将节点问答发给 API。
  const ideaKey = 'node-v1:' + recipientKey;
  const saved = read(raw);
  function value<K extends Choice>(key: K, fallback?: Prefs[K]): Prefs[K] {
    const item = saved[key];
    return ((options[key] as readonly string[]).includes(item) ? item : fallback ?? options[key][0]) as Prefs[K];
  }
  function trigger(key: 'first' | 'map', enabled: boolean): Trigger {
    const when = value(key, enabled ? 'click' : 'off');
    return when === 'auto' && (mode === 'branch' || !embedded && saved[key + 'For'] !== recipientKey) ? 'click' : when;
  }
  const strategy = value('strategy',target?.local ? 'balanced' : 'save');
  // 兼容旧版“自动”和奇数档。显式选择后，运行策略不会覆盖数量设置。
  const previous = saved.limit === '1' ? '2' : saved.limit === '3' ? '4' : strategy === 'save' ? '2' : '4';
  const configured: Prefs = {
    strategy, chat:value('chat'), first:trigger('first',question), map:trigger('map',directions),
    name:embedded || saved.nameFor === ideaKey ? value('name') : 'off',
    opening:embedded || saved.openingFor === ideaKey ? value('opening') : 'off',
    window:value('window'), parallel:value('parallel'), memory:value('memory'), idle:value('idle'), limit:value('limit',previous),
  };
  const saving = configured.strategy === 'save', active = configured.strategy === 'active';
  const memoryGb = Number(configured.memory);
  const ceiling = embedded ? (memoryGb === 3 ? 32768 : 131072) : 16384;
  if (Number(configured.window) > ceiling) configured.window = 'auto';
  if (embedded && configured.parallel === '2') configured.parallel = 'auto';
  // 128K 是可选上限。后台不因一篇长文占住唯一序列，手动指定的窗口仍然生效。
  const window = Math.min(ceiling, Number(configured.window) || (embedded ? saving ? 4096 : active ? 131072 : 8192
    : saving ? 4096 : active ? 16384 : 8192));
  const backgroundWindow = embedded && configured.window === 'auto' ? Math.min(window, active ? 16384 : 4096) : window;
  const resources = { memoryGb, window, idleSeconds:Number(configured.idle) || (saving ? 60 : active ? 600 : 300) };
  const exploring = automation === 'explore';
  const allowed = automation !== 'focus' && !!target && mode !== 'off';
  const chat = allowed && mode === 'auto' && configured.chat !== 'off';
  const first = allowed && configured.first !== 'off';
  const mapping = allowed && configured.map !== 'off';
  return {
    automation, mode, target, embedded, configured, allowed, resources, backgroundWindow, first, mapping, chat,
    autoFirst: exploring && first && configured.first === 'auto', autoMap: exploring && mapping && configured.map === 'auto',
    name: allowed && mode === 'auto' && configured.name !== 'off',
    opening: exploring && allowed && mode === 'auto' && configured.opening !== 'off',
    ideas: exploring && mode === 'auto' && configured.chat !== 'off' && ideas,
    limit:configured.limit === 'unlimited' ? null : Number(configured.limit),
    parallel:embedded ? 1 : Number(configured.parallel) || (active ? 2 : 1),
    change(key: Choice, next: string) {
      if (!(options[key] as readonly string[]).includes(next)) return;
      const data = { ...read(snapshot()), [key]:next };
      if (key === 'name' || key === 'opening') data[key + 'For'] = ideaKey;
      if (key === 'first' || key === 'map') data[key + 'For'] = recipientKey;
      preferences.setItem(PATH, JSON.stringify(data));
      for (const watch of watches) watch();
    },
  };
}

/** 只在实际提交且允许自动预测时附带整理预算。本机未就绪就略过。 */
export function reviewBudget(settings: ModelSettings | null, version: number, node?:ConversationNode) {
  if (!settings || version !== settings.version || saved() !== 'auto' || automationMode() !== 'explore') return;
  const plan = policy(settings, 'auto', snapshot(), false, false, preferences.getItem('mindnova.intent.ideas') !== 'off');
  if (!plan.chat && !plan.autoFirst && !plan.autoMap && !plan.name && !plan.opening) return;
  const budget = { ...plan.resources, window:plan.backgroundWindow,
    inspiration:!!node && plan.chat && plan.ideas && ready(node,undefined,1) };
  if (settings.taskModels?.nodeContext) {
    if (permits(settings,'nodeContext')) return { ...budget, source:'api' as const };
    return;
  }
  const localRevision = !settings.localIntent?.target && installedRevision(settings.localIntent);
  if (localRevision) {
    const readAhead = plan.embedded && (plan.chat || plan.autoFirst || plan.autoMap)
      ? { chat:plan.chat, first:plan.autoFirst, directions:plan.autoMap, capsule:false, limit:plan.limit }
      : undefined;
    return { ...budget, source:'local' as const, localRevision, readAhead };
  }
}

/** 桌宠感知心情时可以借用的本机模型。回答后本来就要用它补全才借，专注模式和关闭意图识别时不借。 */
export function spareModel(settings: ModelSettings | null) {
  if (!settings || saved() === 'off' || automationMode() === 'focus' || !usesLocalIntent(settings)) return;
  const localRevision = !settings.localIntent?.target && installedRevision(settings.localIntent);
  if (!localRevision) return;
  const { memoryGb, idleSeconds } = localResources(settings);
  return { localRevision, memoryGb, idleSeconds };
}

export function useIntentPolicy(settings: ModelSettings | null) {
  const mode = useIntentSetting();
  const automation = useAutomation();
  const first = useIntentOption('question'), map = useIntentOption('directions'), ideas = useIntentOption('ideas');
  const raw = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => policy(settings,mode,raw,first,map,ideas,automation),[settings,mode,raw,first,map,ideas,automation]);
}

function recipient(settings: ModelSettings | null) {
  const localIntent = settings?.localIntent;
  if (usesLocalIntent(settings)) {
    if (settings?.version === undefined || !installedRevision(localIntent)) return;
    const label = 'Qwen3.5-2B';
    return { version: settings.version, label, to: label + ' · 本机推理', local: true };
  }
  const model = settings?.taskModels?.intent ?? settings;
  if (!model || model.provider !== 'openai' || settings?.version === undefined) return;
  const local = localAddress(model.baseUrl);
  const name = modelLabel(model);
  return { version: settings.version, label: name, to: name + ' ' + (local ? '本机服务' : originOf(model.baseUrl)), local };
}
