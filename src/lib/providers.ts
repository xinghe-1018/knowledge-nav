import type { Settings } from '@/types';

/**
 * 厂商预设（OpenAI 兼容）。
 * id 即 settings.provider：deepseek 走 @ai-sdk/deepseek 官方通道，
 * 其余一律走 @ai-sdk/openai-compatible（baseURL + /chat/completions 协议）。
 * custom 不预填，保留用户当前的 Base URL / Model。
 */
export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  hint: string;
}

const CUSTOM_PRESET: ProviderPreset = {
  id: 'custom',
  label: '自定义（OpenAI 兼容）',
  baseUrl: '',
  model: '',
  hint: '保留当前 Base URL / Model；手动填写任何 OpenAI 兼容端点。',
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    hint: '默认厂商，走官方 SDK；端点不带 /v1 后缀。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: 'OpenAI 官方端点；模型可改 gpt-4o 等。',
  },
  {
    id: 'moonshot',
    label: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    hint: '月之暗面 Kimi；长上下文可改 moonshot-v1-32k / 128k。',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    hint: '智谱 BigModel 开放平台，端点后缀是 /v4。',
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    hint: '阿里云百炼 DashScope 的 OpenAI 兼容模式。',
  },
  {
    id: 'qwen-token-plan',
    label: '通义千问 Token Plan',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    model: 'qwen4-max',
    hint: '千问 Token Plan 套餐端点（OpenAI 兼容）；可访问模型以测试连接后拉取的 /models 列表为准。',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    hint: '硅基流动聚合平台；模型 id 带厂商前缀。',
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    hint: '本地 Ollama，无需密钥；模型 id 为本地模型标签。',
  },
  CUSTOM_PRESET,
];

/** 按 id 取预设；未知 id 兜底 custom（不抛错、不清空当前值）。 */
export function getProviderPreset(id: string): ProviderPreset {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) ?? CUSTOM_PRESET;
}

/**
 * 选预设 → 设置 patch（纯函数，SettingsPage 与单测共用）。
 * 非 custom：记录 provider 并预填 baseUrl/model；custom：只记录 provider，保留当前值。
 */
export function applyProviderPreset(providerId: string): Partial<Settings> {
  const preset = getProviderPreset(providerId);
  if (preset.id === 'custom') return { provider: 'custom' };
  return { provider: preset.id, baseUrl: preset.baseUrl, model: preset.model };
}
