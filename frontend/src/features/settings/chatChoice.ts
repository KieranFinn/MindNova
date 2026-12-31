import { assignModelTasks } from '../../shared/api';
import { realModelOnly } from '../../shared/shell';
import type { ModelProfile, ModelProfiles } from '../../shared/types';

export function supportsChat(profile: ModelProfile) {
  return profile.capabilities.includes('chat') && (!realModelOnly || profile.provider !== 'fake');
}

// 只改对话这一项。选回默认连接时也恢复跟随，不覆盖其他任务或本机意图来源。
export function selectChat(state: ModelProfiles, id: string) {
  const tasks = { ...state.tasks };
  if (id === state.defaultId) delete tasks.chat;
  else tasks.chat = id;
  return assignModelTasks(state.version, state.defaultId, tasks, state.intentSource);
}
