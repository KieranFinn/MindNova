/** 复制和导入只通过这七个字段。不能带入密钥、已验证状态、任务分配和模板编号。 */
import type { Capability, ModelProfiles, ModelSettings, ModelTask, ProfileTemplate } from './types';

export const CAPABILITIES: Record<Capability, string> = {
  chat: '对话', stream: '流式', structured: '结构化', embedding: '向量',
};
export const TASKS: Record<ModelTask, string> = {
  chat: '对话', summary: '早期对话摘要', merge: '融合', diagram: '静态图示', relation: '关系判断', embedding: '向量',
  intent: '意图识别', nodeContext: '节点整理', coach: '练习分析', illustration: '交互图解与讲解', practice: '出题与补题',
  abstract: '向上归纳', followUps: '追问', report: '区域报告',
};

export function modelLabel(model: Pick<ModelSettings, 'profileName' | 'model'>) {
  return model.profileName ? `${model.profileName} · ${model.model}` : model.model;
}

/** 兼容旧版启用本机权重的选择。明确分配后只看任务来源，缺文件也不能自动外发。 */
export function usesLocalIntent(settings: ModelSettings | null) {
  return settings?.intentSource ? settings.intentSource === 'local' : !!settings?.localIntent?.selected;
}

/** 只核对当前选择与安装状态，是否允许发起任务由调用方判断。 */
export function installedRevision(local: ModelSettings['localIntent']) {
  if (!local?.selected || local.invalid || !local.revision) return;
  if (local.choices.some(file => file.variant === local.selected && file.installed)) return local.revision;
}

export function profileFor(state: ModelProfiles, task: ModelTask) {
  const id = state.tasks[task] ?? (['embedding','nodeContext','coach'].includes(task) ? undefined : state.tasks.chat ?? state.defaultId);
  const profile = state.profiles.find(item => item.id === id);
  return profile?.chatModel && (task === 'chat' || !state.tasks[task])
    ? { ...profile, model: profile.chatModel, verified: [] } : profile;
}

/** 保存已确认，刷新请求失败时也可立即切换界面。只传递快捷设置需要的字段。 */
export function settingsFrom(state: ModelProfiles): ModelSettings {
  const chat = profileFor(state, 'chat');
  if (!chat) throw new Error('模型模板里缺少当前对话连接');
  const taskModels: ModelSettings['taskModels'] = {};
  for (const task of Object.keys(state.tasks) as ModelTask[]) {
    const selected = profileFor(state, task);
    if (!selected || task === 'chat') continue;
    taskModels[task] = { provider: selected.provider, model: selected.model, baseUrl: selected.baseUrl, profileName: selected.name };
  }
  return {
    provider: chat.provider, model: chat.model, baseUrl: chat.baseUrl,
    chatReady: chat.provider !== 'fake' && chat.ready, keyOrigins: chat.hasKey ? [originOf(chat.baseUrl)] : [],
    version: state.version, profileName: chat.name, problem: state.problem ?? undefined, locked: state.locked, taskModels,
    intentSource: state.intentSource, chatQuick: state.chatQuick,
  };
}

export function required(task: ModelTask): Capability {
  if (task === 'embedding') return 'embedding';
  return task === 'chat' || task === 'summary' ? 'chat' : 'structured';
}

export function originOf(url: string): string {
  try {
    const value = url.trim();
    const parsed = new URL(value);
    if (parsed.username || parsed.password || !['http:', 'https:'].includes(parsed.protocol)) return '';
    // 与服务端一致，保留显式端口。URL.origin 会自动删掉 :443 和 :80。
    return /^(?:https?):\/\/[^/?#\\\s]+/i.exec(value)?.[0]?.toLowerCase() ?? '';
  } catch {
    return '';
  }
}

export function localAddress(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(originOf(url));
}

function forChat(caps: Capability[]): Capability[] {
  return caps.includes('chat') && !caps.includes('structured') ? [...caps, 'structured'] : [...caps];
}

export function templateOf(profile: ProfileTemplate): ProfileTemplate {
  const { name, provider, baseUrl, model, inputBudget, outputLimit, capabilities } = profile;
  return {
    name, provider,
    baseUrl: provider === 'fake' ? '' : baseUrl,
    model: provider === 'fake' ? '' : model,
    inputBudget, outputLimit, capabilities: forChat(capabilities),
  };
}

export function exportTemplate(profile: ProfileTemplate): string {
  return JSON.stringify({ version: 1, ...templateOf(profile) }, null, 2);
}

function budget(value: unknown, min: number): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 2_000_000);
}

function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CAPABILITIES, value);
}

export function readTemplate(text: string): ProfileTemplate {
  const invalid = new Error('模板格式不正确，请粘贴完整的无密钥 JSON 模板');
  if (text.length > 8192) throw invalid;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw invalid; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid;
  const fields = ['version', 'name', 'provider', 'model', 'baseUrl', 'inputBudget', 'outputLimit', 'capabilities'];
  if (Object.keys(raw).some((key) => !fields.includes(key))) throw invalid;
  const { version, name, provider, model, baseUrl, inputBudget, outputLimit, capabilities } = raw as Record<string, unknown>;
  if (version !== 1 || typeof name !== 'string' || !name.trim() || name.length > 64) throw invalid;
  if (provider !== 'fake' && provider !== 'openai') throw invalid;
  if (typeof model !== 'string' || typeof baseUrl !== 'string' || model.length > 200 || baseUrl.length > 500) throw invalid;
  if (!budget(inputBudget, 128) || !budget(outputLimit, 1)) throw invalid;
  if (!Array.isArray(capabilities) || !capabilities.length || !capabilities.every(isCapability)) throw invalid;
  if (new Set(capabilities).size !== capabilities.length) throw invalid;
  if (capabilities.some((cap) => cap !== 'embedding') && !capabilities.includes('chat')) throw invalid;
  if (capabilities.includes('embedding') && !localAddress(baseUrl)) throw new Error('向量服务只允许使用本机地址');
  if (provider === 'fake') {
    if (baseUrl || model) throw invalid;
  } else {
    if (!model.trim() || !originOf(baseUrl) || /[?#\\\s]/.test(baseUrl)) throw invalid;
    const url = new URL(baseUrl);
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw invalid;
  }
  return { name: name.trim(), provider, model: model.trim(), baseUrl, inputBudget, outputLimit, capabilities: forChat(capabilities) };
}
