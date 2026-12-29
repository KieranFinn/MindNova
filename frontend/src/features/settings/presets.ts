export interface ModelPreset {
  id: 'openai' | 'deepseek' | 'custom';
  label: string;
  baseUrl: string;
  model: string;
  hint?: string;
}

// 保持新建时的默认连接，调整显示次序不会改变用户的选择。
export const DEFAULT_PRESET: ModelPreset = {
  id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
};
export const CUSTOM: ModelPreset = {
  id: 'custom', label: '自定义', baseUrl: '', model: '',
  hint: '填写 OpenAI 兼容的基础地址，保留服务商要求的路径，例如 /v1。',
};
export const PRESETS: ModelPreset[] = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '' },
  DEFAULT_PRESET,
  CUSTOM,
];
