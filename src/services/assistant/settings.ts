/**
 * 学习助手模型配置（M9 Phase 2，OUTLINE-NEXT §4.4）。
 *
 * 口径：
 * - 助手可以单独配一套模型（assistantProvider / assistantBaseUrl / assistantModel / assistantApiKey），
 *   任一项留空就等于「沿用主模型」——用户只配主模型时助手照样能跑。
 * - apiKey 只在内存里用：导出永不含 assistantApiKey（schemas.ts 的 zExportedSettings 就没有这个字段）。
 * - mockMode 跟随主设置：mock 模式下助手也走确定性 fixtures，开发/e2e 不烧 token。
 */
import type { Settings } from '@/types';
import { createLlmGateway, type LlmGateway, type LlmGatewayDeps } from '@/services/llm/gateway';
import { getSettings } from '@/stores/settingsStore';

/** 助手实际使用的设置：助手字段非空则覆盖主字段，空则继承。 */
export function assistantSettings(): Settings {
  const main = getSettings();
  return {
    ...main,
    provider: main.assistantProvider.length > 0 ? main.assistantProvider : main.provider,
    baseUrl: main.assistantBaseUrl.length > 0 ? main.assistantBaseUrl : main.baseUrl,
    model: main.assistantModel.length > 0 ? main.assistantModel : main.model,
    apiKey: main.assistantApiKey.length > 0 ? main.assistantApiKey : main.apiKey,
  };
}

/**
 * 助手专用网关：与主网关同一套契约/重试/修复逻辑，只是读不同的设置。
 * 测试可传入 overrides（例如注入 mockProvider / sleep）替换实现。
 */
export function createAssistantGateway(overrides: Partial<LlmGatewayDeps> = {}): LlmGateway {
  return createLlmGateway({ ...overrides, getSettings: overrides.getSettings ?? assistantSettings });
}

/** 默认单例：每个请求实时读 settingsStore。 */
export const assistantGateway = createAssistantGateway();
