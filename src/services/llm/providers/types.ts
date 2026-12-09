import type { z } from 'zod';
import type { LlmTaskId } from '../tasks';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  task: LlmTaskId;
  /** 已过 zod 校验的任务输入；mock provider 用它生成确定性假数据。 */
  input: unknown;
  messages: ChatMessage[];
  temperature: number;
  /** generateObject 用的 schema（T3 传 base 形状版，避免 refine 影响 JSON Schema 注入）。 */
  schema: z.ZodTypeAny;
  signal?: AbortSignal;
}

export interface CompletionResponse {
  object: unknown;
  /** 供修复重试引用的原文（AI SDK 拿不到原文时就 JSON 化 object）。 */
  rawText: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
}

/**
 * 流式生成结果：partials 逐块给出「尚未校验的 DeepPartial 对象」，
 * response 在流结束后解析并校验成完整对象（schema 由 AI SDK 保证）。
 * 网关只用 partials 驱动字流（例如 T6 正文增量），最终仍以 response 走统一 zod 校验。
 */
export interface StreamingCompletion {
  partials: AsyncIterable<unknown>;
  response: Promise<CompletionResponse>;
}

/** LLM 后端抽象：mock（确定性 fixtures）/ AI SDK（DeepSeek 或 openai-compatible 端点）。 */
export interface LlmProvider {
  readonly kind: 'mock' | 'ai-sdk';
  complete(request: CompletionRequest): Promise<CompletionResponse>;
  /** 可选流式实现；缺省时网关退化为一次性 complete（仍可用，只是没有增量）。 */
  completeStream?(request: CompletionRequest): Promise<StreamingCompletion>;
}

/** 粗略 token 估算（中文 2 字 ≈ 1 token）；mock 记账用。 */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 2));
}
