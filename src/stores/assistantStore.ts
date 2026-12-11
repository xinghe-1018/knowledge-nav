/**
 * 随身问答会话 store（M9，OUTLINE-NEXT §4.5 / §4.6）。
 *
 * 三条硬口径：
 * - **流式期间不写库**：onDelta 只改内存；回答结束（done/error）后由 autoSave 的订阅写一次。
 * - history 只取最近 16 条、每条 ≤4000 字；store 上限 200 条（§4.5 / §7.1）。
 * - **Phase 1 先接 mock 回答器**，只为把 UI 四态（空 / 流式 / 完成 / 错误）跑通。
 *   Phase 2 用 setAssistantResponder(...) 把真实 T12 调用接进来（契约见 OUTLINE-NEXT §4.3：
 *   zT12Input {question, history, context} / zT12Output {answer, suggestions, usedContext, disputed}）。
 *
 * 为什么回答器是一个可替换的函数而不是写死在 store 里：store 只负责会话生命周期（push / 流式 /
 * 停止 / 重试 / 截断 / 持久化），回答从哪来是 Phase 2 的接线细节；这样单测能注入确定性回答器，
 * 也避免把假数据写进 UI 组件。
 */
import { create } from 'zustand';
import { newId } from '@/lib/id';
import { captureAssistantContext, type AssistantContext } from '@/services/assistant/context';
import { zAssistantMessage, type AssistantMessageRecord } from '@/types/schemas';

/** 会话条数上限（§7：200 条），超出丢最旧。 */
export const ASSISTANT_HISTORY_LIMIT = 200;
/** 送进 T12 的历史条数（§4.3：最多 16 条）。 */
export const ASSISTANT_PROMPT_WINDOW = 16;
/** 单条历史文本上限（§4.3：≤4000 字）。 */
export const ASSISTANT_TEXT_LIMIT = 4000;

export type AssistantMessageStatus = 'streaming' | 'done' | 'error';

/** 一问一答里的一条消息（内存形状）。status=streaming 只在内存里存在，永不落库。 */
export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  /** 这条消息产生时用户所在页面的节点（可空）。 */
  nodeId?: string;
  /** 这条消息产生时用户所在路由（可空）。 */
  route?: string;
  /** 回答用的模型名。 */
  model?: string;
  usedContext?: boolean;
  disputed?: boolean;
  suggestions?: string[];
  status?: AssistantMessageStatus;
  error?: string;
}

/** 送进模型的历史条目（Phase 2 直接映射 zT12HistoryItem）。 */
export interface AssistantHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

/** 回答器返回的终态（形状对齐 zT12Output；Phase 2 由网关返回同一份形状）。 */
export interface AssistantAnswer {
  answer: string;
  suggestions?: string[];
  usedContext?: boolean;
  disputed?: boolean;
  model?: string;
}

export interface AssistantRespondInput {
  question: string;
  context?: AssistantContext;
  history: AssistantHistoryItem[];
  /** 流式快照（全文，不是增量）；与 T6 的 streamTextOf 口径一致。 */
  onDelta: (textSnapshot: string) => void;
  signal: AbortSignal;
}

export type AssistantResponder = (input: AssistantRespondInput) => Promise<AssistantAnswer>;

export interface AssistantState {
  messages: AssistantMessage[];
  open: boolean;
  busy: boolean;
  /** 窗关着时收到新回答 → 悬浮球上的琥珀点（§4.1）。 */
  unread: boolean;
  /** 提问（context 缺省 = 发送前现场采集当前页）。 */
  ask: (question: string, context?: AssistantContext) => Promise<void>;
  /** 停止流式：保留已收文本并标 done；一个字都没收到就把占位气泡删掉。 */
  stop: () => void;
  /** 重试某条失败/不满意的回答：截断到那条之前，用原提问与当时上下文重答。 */
  retry: (messageId: string) => Promise<void>;
  remove: (id: string) => void;
  clear: () => void;
  setOpen: (open: boolean) => void;
  /** 启动恢复（坏行已由调用方或这里 safeParse 丢弃）。 */
  hydrate: (rows: AssistantMessageRecord[]) => void;
}

/**
 * 每条用户提问当时的上下文。只放内存、不落库：重试时优先复用当时的页面快照；
 * 重启后没有这条记录就退回「重新采当前页」（答案里的页面指代可能变，但比没有上下文好）。
 */
const questionContexts = new Map<string, AssistantContext | undefined>();
let controller: AbortController | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stoppedError(): Error {
  const error = new Error('已停止');
  error.name = 'AbortError';
  return error;
}

function clampText(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

function capMessages(messages: AssistantMessage[]): AssistantMessage[] {
  return messages.length <= ASSISTANT_HISTORY_LIMIT
    ? messages
    : messages.slice(messages.length - ASSISTANT_HISTORY_LIMIT);
}

function contextTarget(context: AssistantContext | undefined): string {
  if (context === undefined) return '这一页';
  return context.nodeLabel ?? context.termKey ?? '这一页';
}

/** Phase 1 的占位回答：明确说明自己是 mock，不冒充真模型内容（禁 emoji）。 */
function mockAnswerOf(question: string, context: AssistantContext | undefined): string {
  const target = contextTarget(context);
  const excerptLine =
    context?.excerpt === undefined
      ? '这次没有引用选中文字。'
      : '你引用的那段是「' + clampText(context.excerpt, 80) + '」。';
  return (
    '（mock 回答）当前是 mock 模式，不联网，这是一段占位回答：关于「' +
    clampText(question.trim(), 120) +
    '」，页面上下文里能拿到的是「' +
    target +
    '」。' +
    excerptLine +
    '接上真实模型（T12）之后，这里会换成带引用与争议标记的回答；现在可以点「停止」看流式怎么收尾。'
  );
}

/** Phase 1 默认回答器：逐块吐字模拟流式，块间带 24ms 延迟，让加载态看得见。 */
async function mockResponder(input: AssistantRespondInput): Promise<AssistantAnswer> {
  const answer = mockAnswerOf(input.question, input.context);
  const chunk = Math.max(1, Math.ceil(answer.length / 6));
  for (let end = chunk; end < answer.length; end += chunk) {
    if (input.signal.aborted) throw stoppedError();
    input.onDelta(answer.slice(0, end));
    await sleep(24);
  }
  if (input.signal.aborted) throw stoppedError();
  input.onDelta(answer);
  return {
    answer,
    suggestions: ['用一句话总结这一页', '举个例子说明'],
    usedContext:
      input.context !== undefined &&
      (input.context.nodeLabel !== undefined || input.context.termKey !== undefined || input.context.markdown !== undefined),
    model: 'mock',
  };
}

let responder: AssistantResponder = mockResponder;

/** Phase 2：把真实 T12 调用接进来；传 null 恢复 mock。 */
export function setAssistantResponder(next: AssistantResponder | null): void {
  responder = next ?? mockResponder;
}

/** 送进模型的历史：最近 N 条、跳过流式/失败/空消息，每条裁到 4000 字（§4.3）。 */
export function buildAssistantHistory(
  messages: AssistantMessage[],
  limit: number = ASSISTANT_PROMPT_WINDOW,
): AssistantHistoryItem[] {
  return messages
    .filter((message) => message.status !== 'streaming' && message.status !== 'error')
    .filter((message) => message.text.trim().length > 0)
    .slice(-limit)
    .map((message) => ({ role: message.role, text: clampText(message.text, ASSISTANT_TEXT_LIMIT) }));
}

/** 内存消息 → 可落库/导出的记录；流式中间态返回 null（永不写库，§4.6）。 */
export function toAssistantRecord(message: AssistantMessage): AssistantMessageRecord | null {
  if (message.status === 'streaming') return null;
  const suggestions = (message.suggestions ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  const parsed = zAssistantMessage.safeParse({
    id: message.id,
    role: message.role,
    text: message.text,
    at: message.at,
    ...(message.nodeId === undefined ? {} : { nodeId: message.nodeId }),
    ...(message.route === undefined ? {} : { route: message.route }),
    ...(message.model === undefined ? {} : { model: message.model }),
    ...(message.usedContext === undefined ? {} : { usedContext: message.usedContext }),
    ...(message.disputed === undefined ? {} : { disputed: message.disputed }),
    ...(suggestions.length === 0 ? {} : { suggestions: suggestions.slice(0, 3) }),
    ...(message.status === undefined ? {} : { status: message.status }),
    ...(message.error === undefined ? {} : { error: message.error }),
  });
  return parsed.success ? parsed.data : null;
}

/** 批量转换（保持顺序、丢掉坏行、只取最近 200 条）。 */
export function toAssistantRecords(messages: AssistantMessage[]): AssistantMessageRecord[] {
  const records: AssistantMessageRecord[] = [];
  for (const message of messages) {
    const record = toAssistantRecord(message);
    if (record !== null) records.push(record);
  }
  return records.slice(-ASSISTANT_HISTORY_LIMIT);
}

/** 落库记录 → 内存消息（hydrate 与 restore 共用）。 */
export function fromAssistantRecord(record: AssistantMessageRecord): AssistantMessage {
  return {
    id: record.id,
    role: record.role,
    text: record.text,
    at: record.at,
    ...(record.nodeId === undefined ? {} : { nodeId: record.nodeId }),
    ...(record.route === undefined ? {} : { route: record.route }),
    ...(record.model === undefined ? {} : { model: record.model }),
    ...(record.usedContext === undefined ? {} : { usedContext: record.usedContext }),
    ...(record.disputed === undefined ? {} : { disputed: record.disputed }),
    ...(record.suggestions === undefined ? {} : { suggestions: record.suggestions }),
    ...(record.status === undefined ? {} : { status: record.status }),
    ...(record.error === undefined ? {} : { error: record.error }),
  };
}

export const useAssistantStore = create<AssistantState>()((set, get) => {
  const patchMessage = (id: string, patch: Partial<AssistantMessage>): void => {
    set((state) => ({
      messages: state.messages.map((message) => (message.id === id ? { ...message, ...patch } : message)),
    }));
  };

  const runReply = async (
    replyId: string,
    question: string,
    context: AssistantContext | undefined,
  ): Promise<void> => {
    const local = new AbortController();
    controller = local;
    const history = buildAssistantHistory(get().messages);
    try {
      const result = await responder({
        question,
        ...(context === undefined ? {} : { context }),
        history,
        signal: local.signal,
        onDelta: (snapshot) => {
          if (!local.signal.aborted) patchMessage(replyId, { text: snapshot });
        },
      });
      if (local.signal.aborted) return;
      patchMessage(replyId, {
        text: result.answer.trim(),
        status: 'done',
        ...(result.model === undefined ? {} : { model: result.model }),
        ...(result.usedContext === undefined ? {} : { usedContext: result.usedContext }),
        ...(result.disputed === undefined ? {} : { disputed: result.disputed }),
        ...(result.suggestions === undefined ? {} : { suggestions: result.suggestions }),
      });
      set((state) => ({ busy: false, unread: !state.open }));
    } catch (caught) {
      if (local.signal.aborted) return;
      patchMessage(replyId, {
        status: 'error',
        error: caught instanceof Error ? caught.message : String(caught),
      });
      set({ busy: false });
    } finally {
      if (controller === local) controller = null;
    }
  };

  return {
    messages: [],
    open: false,
    busy: false,
    unread: false,

    ask: async (question, context) => {
      const text = question.trim();
      if (text.length === 0 || get().busy) return;
      const captured = context ?? captureAssistantContext();
      const at = Date.now();
      const user: AssistantMessage = {
        id: newId('msg'),
        role: 'user',
        text,
        at,
        route: captured.route,
        ...(captured.nodeId === undefined ? {} : { nodeId: captured.nodeId }),
      };
      questionContexts.set(user.id, context);
      const placeholder: AssistantMessage = {
        id: newId('msg'),
        role: 'assistant',
        text: '',
        at: at + 1,
        status: 'streaming',
        route: captured.route,
        ...(captured.nodeId === undefined ? {} : { nodeId: captured.nodeId }),
      };
      set((state) => ({
        messages: capMessages([...state.messages, user, placeholder]),
        busy: true,
        unread: false,
      }));
      await runReply(placeholder.id, text, context);
    },

    stop: () => {
      const local = controller;
      if (local === null) {
        set({ busy: false });
        return;
      }
      controller = null;
      local.abort();
      const streaming = get().messages.find(
        (message) => message.role === 'assistant' && message.status === 'streaming',
      );
      if (streaming === undefined) {
        set({ busy: false });
        return;
      }
      // 一个字都没收到：留一条说明而不是删掉气泡——否则库里只剩一条没人回答的提问，
      // 恢复出来像个 bug（「我明明问过」）；写明停在哪一步更好读。
      patchMessage(streaming.id, {
        text: streaming.text.trim().length === 0 ? '（已停止，没有收到内容。）' : streaming.text,
        status: 'done',
      });
      set((state) => ({ busy: false, unread: !state.open }));
    },

    retry: async (messageId) => {
      if (get().busy) return;
      const messages = get().messages;
      const index = messages.findIndex((message) => message.id === messageId);
      if (index < 0) return;
      const target = messages[index];
      if (target === undefined || target.role !== 'assistant') return;
      let userIndex = -1;
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        if (messages[cursor]?.role === 'user') {
          userIndex = cursor;
          break;
        }
      }
      if (userIndex < 0) return;
      const userMessage = messages[userIndex];
      if (userMessage === undefined) return;
      const context = questionContexts.get(userMessage.id) ?? captureAssistantContext();
      const placeholder: AssistantMessage = {
        id: newId('msg'),
        role: 'assistant',
        text: '',
        at: Date.now(),
        status: 'streaming',
        route: userMessage.route ?? context.route,
        ...(userMessage.nodeId === undefined ? {} : { nodeId: userMessage.nodeId }),
      };
      // 截断到失败那条之前：后面依赖这次回答的消息留着只会错位。
      set({
        messages: capMessages([...messages.slice(0, index), placeholder]),
        busy: true,
        unread: false,
      });
      await runReply(placeholder.id, userMessage.text, context);
    },

    remove: (id) => {
      set((state) => ({ messages: state.messages.filter((message) => message.id !== id) }));
      questionContexts.delete(id);
    },

    clear: () => {
      const local = controller;
      controller = null;
      if (local !== null) local.abort();
      questionContexts.clear();
      set({ messages: [], busy: false, unread: false });
    },

    setOpen: (open) => {
      set(open ? { open, unread: false } : { open });
    },

    hydrate: (rows) => {
      const byId = new Map<string, AssistantMessage>();
      for (const row of rows) {
        const parsed = zAssistantMessage.safeParse(row);
        if (!parsed.success) continue;
        const message = fromAssistantRecord(parsed.data);
        const existing = byId.get(message.id);
        if (existing === undefined || existing.at <= message.at) byId.set(message.id, message);
      }
      const messages = [...byId.values()]
        .sort((left, right) => left.at - right.at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(-ASSISTANT_HISTORY_LIMIT);
      const local = controller;
      controller = null;
      if (local !== null) local.abort();
      set({ messages, busy: false, unread: false });
    },
  };
});
