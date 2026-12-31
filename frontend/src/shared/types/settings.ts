export type IntentSource = 'local' | 'api';
export type IntentVariant = 'Q4_K_M' | 'Q4_K_S';
export type LocalAction = 'install' | 'use' | 'pause' | 'unload' | 'remove' | 'configured';
export interface LocalIntent {
  invalid?: boolean;
  revision?: string;
  selected?: IntentVariant;
  target?: IntentVariant;
  stage: 'idle' | 'downloading' | 'verifying' | 'loading' | 'running' | 'loaded';
  usage?: {
    startupMs: number; loadMs: number; firstMs: number; elapsedMs: number;
    inputTokens: number; outputTokens: number; peakResident: number; peakFootprint: number; peakMetal: number;
    allocated?: number; capacity?: number; reusedTokens?: number;
  };
  choices: { variant: IntentVariant; installed: boolean; size: number; partial: number }[];
  problem?: string;
}

export interface ModelSettings {
  chatQuick?: {
    profileId: string;
    effort?: string;
    inputBudget?: number;
    defaultBudget: number;
    outputLimit?: number;
  };
  localIntent?: LocalIntent;
  intentSource?: IntentSource;
  version?: number;
  profileName?: string;
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  /** 哪些地址已经有密钥（协议 + 主机），没有密钥本身。 */
  keyOrigins: string[];
  chatReady?: boolean;
  locked: boolean;
  problem?: string;
  taskModels?: Partial<Record<ModelTask, Pick<ModelSettings, 'model' | 'baseUrl' | 'provider' | 'profileName'>>>;
}

export interface ChatQuickInput {
  expectedVersion: number;
  profileId: string;
  model?: string;
  effort?: string | null;
  inputBudget?: number | null;
  contextWindow?: number;
}

export type ModelTask = 'chat' | 'summary' | 'intent' | 'nodeContext' | 'coach' | 'illustration' | 'practice' | 'abstract' | 'followUps' | 'report' | 'merge' | 'relation' | 'diagram' | 'embedding';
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
  chatModel?: string;
  id: string;
  verified: Capability[];
  ready: boolean;
  hasKey: boolean;
}

export type TaskAssignments = Partial<Record<ModelTask, string>>;
export interface ModelProfiles {
  chatQuick?: ModelSettings['chatQuick'];
  profiles: ModelProfile[];
  defaultId: string;
  tasks: TaskAssignments;
  intentSource?: IntentSource;
  version: number;
  locked: boolean;
  problem: string | null;
}

export interface ConnectionCheck {
  version?: number;
  code?: string;
  ok: boolean;
  message: string;
  latencyMs: number | null;
}

export type CatalogRequest = { expectedVersion: number; baseUrl: string } & (
  | { scope: 'local'; apiKey?: never; profileId?: never }
  | { scope: 'chat'; apiKey?: string; profileId?: never }
  | { scope: 'template'; apiKey?: string; profileId?: string }
);

export interface ListedModel {
  id: string;
  maxOutputTokens?: number;
  reasoningEfforts?: string[];
  defaultEffort?: string;
  canDisableThinking?: boolean;
  sizeBytes?: number;
  parameters?: string;
  quantization?: string;
  contextWindow?: number;
  cloud: boolean;
  embeddingOnly: boolean;
}

export interface ModelCatalog {
  source: 'ollama' | 'openai';
  models: ListedModel[];
  partial: boolean;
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
