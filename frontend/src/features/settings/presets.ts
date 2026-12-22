export interface ModelPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** 空着表示要用户自己填：各家型号更新快，本机装了什么也只有用户知道。 */
  model: string;
  hint: string;
}

/** 都是 OpenAI 兼容接口。地址和型号于 2026-12-22 对照 DeepSeek、MiniMax 官方文档核对过。 */
export const PRESETS: ModelPreset[] = [
  {
    id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
    hint: '旧型号 deepseek-chat 已在 2026 年 7 月停用。',
  },
  {
    id: 'minimax', label: 'MiniMax', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M4',
    hint: 'V1 用的就是 MiniMax。',
  },
  {
    id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '',
    hint: '型号请按官方文档填写。',
  },
  {
    id: 'ollama', label: '本机 Ollama', baseUrl: 'http://localhost:11434/v1', model: '',
    hint: '不需要密钥，内容不出这台电脑。型号可以用 ollama list 查看。',
  },
];
