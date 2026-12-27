export interface ModelSettings {
  version?: number;
  profileName?: string;
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  /** 哪些地址已经有密钥（协议 + 主机），没有密钥本身。 */
  keyOrigins: string[];
  locked: boolean;
  problem?: string;
  taskModels?: Partial<Record<ModelTask, Pick<ModelSettings, 'model' | 'baseUrl' | 'provider' | 'profileName'>>>;
}

export type ModelTask = 'chat' | 'summary' | 'abstract' | 'followUps' | 'knowledge' | 'report' | 'merge' | 'relation' | 'diagram' | 'embedding';
export type Capability = 'chat' | 'stream' | 'structured' | 'embedding';

export interface ProfileTemplate {
  name: string;
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  inputBudget: number | null;
  outputLimit: number | null;
  capabilities: Capability[];
}

export interface ModelProfile extends ProfileTemplate {
  id: string;
  verified: Capability[];
  ready: boolean;
  hasKey: boolean;
}

export type TaskAssignments = Partial<Record<ModelTask, string>>;
export interface ModelProfiles {
  profiles: ModelProfile[];
  defaultId: string;
  tasks: TaskAssignments;
  version: number;
  locked: boolean;
  problem: string | null;
}

export interface ConnectionCheck {
  version?: number;
  ok: boolean;
  message: string;
  latencyMs: number | null;
}

export interface ModelSettingsInput {
  expectedVersion?: number;
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  apiKey: string | null;
}

export interface UpdateStatus {
  /** 从源码运行、在安卓上都不能自动更新。 */
  supported: boolean;
  current: string;
  stage: 'none' | 'available' | 'downloading' | 'ready';
  latest: string | null;
  notes: string;
  progress: number;
  /** 上次下载没成功的原因。 */
  message: string | null;
}
