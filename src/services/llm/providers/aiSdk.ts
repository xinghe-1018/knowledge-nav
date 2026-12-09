import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject, streamObject, type ModelMessage, type RepairTextFunction } from 'ai';
import type { Settings } from '@/types';
import type { CompletionRequest, CompletionResponse, LlmProvider, StreamingCompletion } from './types';
import { llmFetch } from '../transport';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

function createLanguageModel(settings: Settings) {
  const apiKey = settings.apiKey || 'missing-api-key';
  // 厂商预设决定通道：deepseek 走 @ai-sdk/deepseek；其余（含 custom）一律 OpenAI 兼容。
  if (settings.provider === 'deepseek') {
    const baseUrl = settings.baseUrl.trim();
    const provider = createDeepSeek({
      apiKey,
      fetch: llmFetch,
      ...(baseUrl === '' || baseUrl === DEEPSEEK_BASE_URL ? {} : { baseURL: baseUrl }),
    });
    return provider(settings.model);
  }
  const provider = createOpenAICompatible({
    name: settings.provider,
    baseURL: settings.baseUrl,
    apiKey,
    fetch: llmFetch,
  });
  return provider(settings.model);
}

/** 去掉模型偶尔包上的 ```json 围栏，交给 AI SDK 继续解析。 */
const repairText: RepairTextFunction = async ({ text }) => {
  const trimmed = text.trim();
  const stripped = trimmed.startsWith('```')
    ? trimmed.replace(/^```[a-zA-Z]*\s*/u, '').replace(/\s*```$/u, '').trim()
    : trimmed;
  return stripped.length > 0 ? stripped : null;
};

function splitMessages(messages: CompletionRequest['messages']): {
  instructions: string;
  messages: ModelMessage[];
} {
  const instructions = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n');
  const chat = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content }));
  return { instructions, messages: chat as ModelMessage[] };
}

/**
 * Vercel AI SDK provider（OUTLINE §7.1，2026-12-08 采纳为 v1 默认网关，替代 openai SDK）。
 * provider='deepseek' 走 @ai-sdk/deepseek；其余厂商/自定义端点走 @ai-sdk/openai-compatible 的 createOpenAICompatible（name=provider）。
 * 重试由上层网关统一控制（maxRetries: 0），schema 即 zod（AI SDK 内置 schema 注入与解析）。
 */
export function createAiSdkProvider(settings: Settings): LlmProvider {
  const model = createLanguageModel(settings);
  const common = (request: CompletionRequest) => {
    const { instructions, messages } = splitMessages(request.messages);
    return {
      model,
      schema: request.schema,
      ...(instructions.length > 0 ? { instructions } : {}),
      messages,
      temperature: request.temperature,
      maxRetries: 0,
      ...(request.signal === undefined ? {} : { abortSignal: request.signal }),
      repairText,
    };
  };

  return {
    kind: 'ai-sdk',
    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      const startedAt = Date.now();
      const result = await generateObject(common(request));
      return {
        object: result.object,
        rawText: JSON.stringify(result.object),
        model: result.response.modelId || settings.model,
        promptTokens: result.usage.inputTokens ?? 0,
        completionTokens: result.usage.outputTokens ?? 0,
        durationMs: Date.now() - startedAt,
      };
    },
    async completeStream(request: CompletionRequest): Promise<StreamingCompletion> {
      const startedAt = Date.now();
      const result = streamObject(common(request));
      const response: Promise<CompletionResponse> = (async () => {
        const object = await result.object;
        const usage = await result.usage;
        const meta = await result.response;
        return {
          object,
          rawText: JSON.stringify(object),
          model: meta.modelId || settings.model,
          promptTokens: usage.inputTokens ?? 0,
          completionTokens: usage.outputTokens ?? 0,
          durationMs: Date.now() - startedAt,
        };
      })();
      return { partials: result.partialObjectStream, response };
    },
  };
}
