/**
 * 把随身问答接上真实 T12 调用（M9 Phase 2，OUTLINE-NEXT §4.3 / §4.5）。
 *
 * store 只认一个可替换的回答器（setAssistantResponder）；这里把 AssistantRespondInput
 * 翻译成 zT12Input，交给助手网关 runStream('T12')，再把 zT12Output 翻译回 AssistantAnswer。
 * 错误不吞：网关的 LlmError / 取消信号原样抛给 store，由 store 写进错误气泡。
 */
import type { AssistantContext } from '@/services/assistant/context';
import type { T12Context, T12Input, T12Output } from '@/services/llm/contracts';
import type { LlmGateway } from '@/services/llm/gateway';
import {
  ASSISTANT_PROMPT_WINDOW,
  ASSISTANT_TEXT_LIMIT,
  setAssistantResponder,
  type AssistantAnswer,
  type AssistantHistoryItem,
  type AssistantRespondInput,
} from '@/stores/assistantStore';
import { assistantGateway } from './settings';

let installed = false;

/** AssistantContext（UI 采集）→ T12 契约里的 context（只保留 schema 允许的字段）。 */
export function toT12Context(context: AssistantContext): T12Context {
  return {
    route: context.route,
    ...(context.nodeId === undefined ? {} : { nodeId: context.nodeId }),
    ...(context.nodeLabel === undefined ? {} : { nodeLabel: context.nodeLabel }),
    ...(context.nodeKey === undefined ? {} : { nodeKey: context.nodeKey }),
    ...(context.markdown === undefined ? {} : { markdown: context.markdown }),
    ...(context.excerpt === undefined ? {} : { excerpt: context.excerpt }),
    ...(context.termKey === undefined ? {} : { termKey: context.termKey }),
    ...(context.pathLabels === undefined ? {} : { pathLabels: context.pathLabels }),
  };
}

/** 历史只送最近 16 条、每条裁到 4000 字（§4.3）；空文本丢掉，避免 schema 拒收。 */
export function toT12History(history: AssistantHistoryItem[]): T12Input['history'] {
  return history
    .filter((item) => item.text.trim().length > 0)
    .slice(-ASSISTANT_PROMPT_WINDOW)
    .map((item) => ({ role: item.role, text: item.text.slice(0, ASSISTANT_TEXT_LIMIT) }));
}

/** AssistantRespondInput → zT12Input。 */
export function toT12Input(input: AssistantRespondInput): T12Input {
  return {
    question: input.question.trim(),
    history: toT12History(input.history),
    ...(input.context === undefined ? {} : { context: toT12Context(input.context) }),
  };
}

/**
 * 真实回答器：流式快照直接转给 store；终态对象按 zT12Output 已校验过。
 * gateway 参数默认用单例，测试可注入假的 LlmGateway 断言错误不被吞。
 */
export async function respondWithT12(
  input: AssistantRespondInput,
  gateway: LlmGateway = assistantGateway,
): Promise<AssistantAnswer> {
  // 用户在请求发出前就点了停止：直接按取消结束，不要白烧一次 token。
  if (input.signal.aborted) {
    const error = new Error('已停止');
    error.name = 'AbortError';
    throw error;
  }
  const result = await gateway.runStream('T12', toT12Input(input), {
    signal: input.signal,
    onDelta: (textSnapshot) => input.onDelta(textSnapshot),
  });
  const output = result.output as T12Output;
  return {
    answer: output.answer,
    ...(output.suggestions.length === 0 ? {} : { suggestions: output.suggestions }),
    usedContext: output.usedContext,
    disputed: output.disputed,
    model: result.mock ? 'mock' : result.model,
  };
}

/** 挂上真实 T12 回答器（幂等；AppLayout 挂载时调用一次）。 */
export function installAssistantResponder(): void {
  if (installed) return;
  installed = true;
  setAssistantResponder(respondWithT12);
}

/** 卸下真实回答器，回到 Phase 1 的内置 mock 回答器（测试/热重载用）。 */
export function uninstallAssistantResponder(): void {
  if (!installed) return;
  installed = false;
  setAssistantResponder(null);
}

export function isAssistantResponderInstalled(): boolean {
  return installed;
}
