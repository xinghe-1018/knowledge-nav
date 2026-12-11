import { buildMockOutput } from '../mock/fixtures';
import type { CompletionRequest, CompletionResponse, LlmProvider, StreamingCompletion } from './types';
import { estimateTokens } from './types';

/**
 * 把完整对象拆成「渐进 partial」：mock 侧没有真流，但 T6/T8 的正文增量同样需要被驱动，
 * 否则前端流式 UI 在 mock 模式下永远走不到增量路径（AGENTS.md 铁律 11）。
 */
async function* partialSequence(object: unknown, steps = 4): AsyncIterable<unknown> {
  const record = typeof object === 'object' && object !== null ? (object as Record<string, unknown>) : {};
  const markdown = typeof record.markdown === 'string' ? record.markdown : undefined;
  const brief = typeof record.brief === 'string' ? record.brief : undefined;
  // T12（随身问答）的流式正文在 answer 字段，其余任务用 markdown / brief。
  const answer = typeof record.answer === 'string' ? record.answer : undefined;
  const full = markdown ?? brief ?? answer ?? '';
  if (full.length === 0) {
    yield object;
    return;
  }
  for (let index = 1; index <= steps; index += 1) {
    const cut = Math.ceil((full.length * index) / steps);
    yield {
      ...record,
      ...(markdown === undefined ? {} : { markdown: full.slice(0, cut), brief: full.slice(0, cut) }),
      ...(answer === undefined ? {} : { answer: full.slice(0, cut) }),
    };
  }
}

/** mock provider：确定性假数据，无网络、无 key（OUTLINE §7.1 / AGENTS.md 铁律 11）。 */
export function createMockProvider(): LlmProvider {
  async function complete(request: CompletionRequest): Promise<CompletionResponse> {
    const startedAt = Date.now();
    const object = buildMockOutput(request.task, request.input);
    const rawText = JSON.stringify(object);
    return {
      object,
      rawText,
      model: 'mock',
      promptTokens: estimateTokens(JSON.stringify(request.input)),
      completionTokens: estimateTokens(rawText),
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    kind: 'mock',
    complete,
    async completeStream(request: CompletionRequest): Promise<StreamingCompletion> {
      const response = await complete(request);
      return { partials: partialSequence(response.object), response: Promise.resolve(response) };
    },
  };
}
