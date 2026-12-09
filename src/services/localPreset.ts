import { z } from 'zod';
import { getSettings, useSettingsStore } from '@/stores/settingsStore';

/**
 * 本机预置配置（仅本机便利，非产品功能）：同源静态文件 /local-config.json。
 * 用途：把用户自己的厂商端点/密钥一次性灌进浏览器设置，免得手贴密钥。
 * 安全口径：只读同源 localhost 静态文件；自动化（navigator.webdriver）与 ?nopreset=1 跳过；
 * 仅当当前 apiKey 为空（还没配置过）才应用；密钥不进导出 bundle（铁律 5 不变）。
 */
export const LOCAL_PRESET_PATH = '/local-config.json';
export const LOCAL_PRESET_FLAG = 'kn.localPresetApplied';

export const zLocalConfig = z.object({
  provider: z.string().min(1),
  baseUrl: z.string().url(),
  model: z.string().min(1),
  apiKey: z.string().min(1),
  mockMode: z.boolean().optional(),
});
export type LocalConfig = z.infer<typeof zLocalConfig>;

export function shouldApplyLocalPreset(current: { apiKey: string }, env: { webdriver: boolean; search: string }): boolean {
  if (env.webdriver) return false;
  if (/[?&]nopreset=1/.test(env.search)) return false;
  return current.apiKey.trim() === '';
}

export async function applyLocalPreset(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
  const env = { webdriver: navigator.webdriver === true, search: window.location.search };
  if (!shouldApplyLocalPreset(getSettings(), env)) return false;
  try {
    const res = await fetchImpl(LOCAL_PRESET_PATH, { cache: 'no-store' });
    if (!res.ok) return false;
    const parsed = zLocalConfig.safeParse(await res.json());
    if (!parsed.success) {
      console.warn('[localPreset] local-config.json 形状不合法，忽略');
      return false;
    }
    const cfg = parsed.data;
    useSettingsStore.getState().update({
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      apiKey: cfg.apiKey,
      mockMode: cfg.mockMode ?? false,
    });
    localStorage.setItem(LOCAL_PRESET_FLAG, '1');
    return true;
  } catch (error) {
    console.warn('[localPreset] 读取本机预置失败，忽略：', error);
    return false;
  }
}