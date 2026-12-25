export interface ModelSettings {
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  /** 哪些地址已经有密钥（协议 + 主机），没有密钥本身。 */
  keyOrigins: string[];
  locked: boolean;
}

export interface ModelSettingsInput {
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
