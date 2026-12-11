/**
 * 助手会话 store（M9，OUTLINE-NEXT §4.5）。
 *
 * 覆盖会话生命周期：提问 → 流式快照 → 完成/失败/停止 → 重试；以及落库/导出前的转换规则
 * （流式中间态永不落库、history 窗口 16 条、每条约 4000 字、store 上限 200 条）。
 * Phase 1 的回答器是注入的假实现；默认 mock 回答器另有一条冒烟用例。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantContext } from '@/services/assistant/context';
import {
  ASSISTANT_HISTORY_LIMIT,
  ASSISTANT_PROMPT_WINDOW,
  ASSISTANT_TEXT_LIMIT,
  buildAssistantHistory,
  setAssistantResponder,
  toAssistantRecord,
  toAssistantRecords,
  useAssistantStore,
  type AssistantAnswer,
  type AssistantMessage,
  type AssistantRespondInput,
} from '@/stores/assistantStore';
import { zAssistantMessage } from '@/types/schemas';

const CONTEXT: AssistantContext = {
  route: '/node/node-1',
  nodeId: 'node-1',
  nodeLabel: '测试节点',
  nodeKey: '测试节点',
  markdown: '这一页讲的是测试节点。',
};

function makeAnswer(patch: Partial<AssistantAnswer> = {}): AssistantAnswer {
  return { answer: '这是答案。', model: 'mock', ...patch };
}

/** 可控回答器：先吐一段快照，然后等测试放行再返回终态。 */
function gatedResponder(answer: AssistantAnswer, snapshot = '半句'): {
  responder: (input: AssistantRespondInput) => Promise<AssistantAnswer>;
  release: () => void;
  gate: Promise<void>;
} {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const responder = async (input: AssistantRespondInput): Promise<AssistantAnswer> => {
    if (snapshot.length > 0) input.onDelta(snapshot);
    await gate;
    return answer;
  };
  return { responder, release, gate };
}

function makeMessage(patch: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: 'msg-' + Math.random().toString(36).slice(2, 10),
    role: 'assistant',
    text: '历史回答',
    at: 1000,
    status: 'done',
    ...patch,
  };
}

beforeEach(() => {
  setAssistantResponder(null);
  useAssistantStore.getState().hydrate([]);
  useAssistantStore.getState().setOpen(false);
  useAssistantStore.getState().clear();
});

afterEach(() => {
  setAssistantResponder(null);
  useAssistantStore.getState().clear();
});

describe('ask · 提问与流式', () => {
  it('提问先推入用户消息 + 流式占位，busy 置真', async () => {
    const gated = gatedResponder(makeAnswer());
    setAssistantResponder(gated.responder);
    const pending = useAssistantStore.getState().ask('这一页讲什么？', CONTEXT);
    await Promise.resolve();
    const state = useAssistantStore.getState();
    expect(state.busy).toBe(true);
    expect(state.messages).toHaveLength(2);
    expect(state.messages[0]?.role).toBe('user');
    expect(state.messages[0]?.text).toBe('这一页讲什么？');
    expect(state.messages[0]?.route).toBe(CONTEXT.route);
    expect(state.messages[0]?.nodeId).toBe('node-1');
    expect(state.messages[1]?.role).toBe('assistant');
    expect(state.messages[1]?.status).toBe('streaming');
    gated.release();
    await pending;
  });

  it('完成后写入答案 / 建议 / usedContext / 模型', async () => {
    setAssistantResponder(async () =>
      makeAnswer({
        answer: '线性回归是最小二乘拟合。',
        suggestions: ['举个例子', '和逻辑回归的区别'],
        usedContext: true,
        model: 'deepseek-chat',
      }),
    );
    await useAssistantStore.getState().ask('线性回归是什么？', CONTEXT);
    const state = useAssistantStore.getState();
    expect(state.busy).toBe(false);
    const reply = state.messages[1];
    expect(reply?.status).toBe('done');
    expect(reply?.text).toBe('线性回归是最小二乘拟合。');
    expect(reply?.suggestions).toEqual(['举个例子', '和逻辑回归的区别']);
    expect(reply?.usedContext).toBe(true);
    expect(reply?.model).toBe('deepseek-chat');
  });

  it('onDelta 快照只改这一条消息、不新增消息', async () => {
    const gated = gatedResponder(makeAnswer({ answer: '完整答案' }), '第一段');
    setAssistantResponder(gated.responder);
    const pending = useAssistantStore.getState().ask('问题', CONTEXT);
    await Promise.resolve();
    const midway = useAssistantStore.getState();
    expect(midway.messages).toHaveLength(2);
    expect(midway.messages[1]?.text).toBe('第一段');
    gated.release();
    await pending;
    expect(useAssistantStore.getState().messages).toHaveLength(2);
  });

  it('空白问题不发起提问', async () => {
    await useAssistantStore.getState().ask('   ', CONTEXT);
    expect(useAssistantStore.getState().messages).toHaveLength(0);
    expect(useAssistantStore.getState().busy).toBe(false);
  });

  it('正在回答时再次提问被忽略', async () => {
    const gated = gatedResponder(makeAnswer());
    setAssistantResponder(gated.responder);
    const pending = useAssistantStore.getState().ask('第一问', CONTEXT);
    await Promise.resolve();
    await useAssistantStore.getState().ask('第二问', CONTEXT);
    expect(useAssistantStore.getState().messages).toHaveLength(2);
    gated.release();
    await pending;
  });

  it('未传上下文时自动采集（node 环境下 route 为 /）', async () => {
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题');
    const user = useAssistantStore.getState().messages[0];
    expect(user?.route).toBe('/');
    expect(user?.nodeId).toBeUndefined();
  });
});

describe('stop · 停止流式', () => {
  it('保留已收文本并标 done', async () => {
    const gated = gatedResponder(makeAnswer({ answer: '完整答案' }), '已经收到的半句');
    setAssistantResponder(gated.responder);
    const pending = useAssistantStore.getState().ask('问题', CONTEXT);
    await Promise.resolve();
    useAssistantStore.getState().stop();
    const stopped = useAssistantStore.getState();
    expect(stopped.busy).toBe(false);
    expect(stopped.messages[1]?.status).toBe('done');
    expect(stopped.messages[1]?.text).toBe('已经收到的半句');
    gated.release();
    await pending;
    // 迟到的终态不再覆盖已停止的回答
    expect(useAssistantStore.getState().messages[1]?.text).toBe('已经收到的半句');
  });

  it('一个字都没收到时留下说明而不是空气泡', async () => {
    const gated = gatedResponder(makeAnswer(), '');
    setAssistantResponder(gated.responder);
    const pending = useAssistantStore.getState().ask('问题', CONTEXT);
    await Promise.resolve();
    useAssistantStore.getState().stop();
    const stopped = useAssistantStore.getState();
    expect(stopped.messages[1]?.status).toBe('done');
    expect(stopped.messages[1]?.text).toContain('已停止');
    gated.release();
    await pending;
  });

  it('空闲时 stop 是空操作', () => {
    useAssistantStore.getState().stop();
    expect(useAssistantStore.getState().busy).toBe(false);
    expect(useAssistantStore.getState().messages).toHaveLength(0);
  });
});

describe('错误与重试', () => {
  it('回答器抛错 → error 状态 + 可读错误，用户消息保留', async () => {
    setAssistantResponder(async () => {
      throw new Error('网关超时');
    });
    await useAssistantStore.getState().ask('问题', CONTEXT);
    const state = useAssistantStore.getState();
    expect(state.busy).toBe(false);
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1]?.status).toBe('error');
    expect(state.messages[1]?.error).toBe('网关超时');
  });

  it('retry 截断失败回答并重新回答', async () => {
    setAssistantResponder(async () => {
      throw new Error('第一次失败');
    });
    await useAssistantStore.getState().ask('问题', CONTEXT);
    const failedId = useAssistantStore.getState().messages[1]?.id as string;
    setAssistantResponder(async () => makeAnswer({ answer: '第二次成功' }));
    await useAssistantStore.getState().retry(failedId);
    const state = useAssistantStore.getState();
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1]?.status).toBe('done');
    expect(state.messages[1]?.text).toBe('第二次成功');
    expect(state.messages[1]?.id).not.toBe(failedId);
  });

  it('retry 复用原提问与当时上下文', async () => {
    const calls: AssistantRespondInput[] = [];
    setAssistantResponder(async (input) => {
      calls.push(input);
      if (calls.length === 1) throw new Error('第一次失败');
      return makeAnswer();
    });
    await useAssistantStore.getState().ask('原始提问', CONTEXT);
    const failedId = useAssistantStore.getState().messages[1]?.id as string;
    await useAssistantStore.getState().retry(failedId);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.question).toBe('原始提问');
    expect(calls[1]?.context).toEqual(CONTEXT);
  });

  it('对用户消息 retry 不做任何事', async () => {
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题', CONTEXT);
    const userId = useAssistantStore.getState().messages[0]?.id as string;
    await useAssistantStore.getState().retry(userId);
    expect(useAssistantStore.getState().messages).toHaveLength(2);
  });
});

describe('buildAssistantHistory · 送进模型的历史窗口', () => {
  it('跳过流式/失败/空消息，取最近 16 条', () => {
    const messages: AssistantMessage[] = [];
    for (let index = 0; index < 20; index += 1) {
      messages.push(makeMessage({ id: 'm' + index, role: index % 2 === 0 ? 'user' : 'assistant', at: index }));
    }
    messages.push(makeMessage({ id: 'streaming', status: 'streaming' }));
    messages.push(makeMessage({ id: 'failed', status: 'error' }));
    messages.push(makeMessage({ id: 'empty', text: '  ' }));
    const history = buildAssistantHistory(messages);
    expect(history).toHaveLength(ASSISTANT_PROMPT_WINDOW);
    expect(history[history.length - 1]?.text).toBe('历史回答');
    expect(history.some((item) => item.text.trim().length === 0)).toBe(false);
  });

  it('单条文本裁到 4000 字', () => {
    const long = makeMessage({ text: '字'.repeat(ASSISTANT_TEXT_LIMIT + 50) });
    const history = buildAssistantHistory([long]);
    expect(history[0]?.text).toHaveLength(ASSISTANT_TEXT_LIMIT);
  });
});

describe('落库前转换与 hydrate', () => {
  it('流式中间态不产出记录', () => {
    expect(toAssistantRecord(makeMessage({ status: 'streaming' }))).toBeNull();
  });

  it('done / error 记录能过 zAssistantMessage', () => {
    const done = toAssistantRecord(
      makeMessage({ status: 'done', suggestions: ['例子', '  ', '区别'], usedContext: true, nodeId: 'node-1' }),
    );
    expect(done).not.toBeNull();
    expect(zAssistantMessage.safeParse(done).success).toBe(true);
    expect(done?.suggestions).toEqual(['例子', '区别']);
    const failed = toAssistantRecord(makeMessage({ status: 'error', text: '', error: '网关超时' }));
    expect(failed?.status).toBe('error');
    expect(failed?.error).toBe('网关超时');
  });

  it('批量转换只保留最近 200 条', () => {
    const messages = Array.from({ length: ASSISTANT_HISTORY_LIMIT + 10 }, (_, index) =>
      makeMessage({ id: 'm' + index, at: index }),
    );
    const records = toAssistantRecords(messages);
    expect(records).toHaveLength(ASSISTANT_HISTORY_LIMIT);
    expect(records[0]?.id).toBe('m10');
  });

  it('hydrate 按 id 去重保留较新、按时间排序、丢弃坏行', () => {
    useAssistantStore.getState().hydrate([
      { id: 'a', role: 'user', text: '早的', at: 10 },
      { id: 'b', role: 'assistant', text: '回答', at: 20, status: 'done' },
      { id: 'a', role: 'user', text: '晚的', at: 30 },
      { id: '', role: 'user', text: '坏行', at: 40 },
    ]);
    const messages = useAssistantStore.getState().messages;
    expect(messages).toHaveLength(2);
    // 按 at 升序：b(20) 在前，去重后留下的「晚的」(30) 在后
    expect(messages[0]?.id).toBe('b');
    expect(messages[1]?.id).toBe('a');
    expect(messages[1]?.text).toBe('晚的');
  });

  it('clear 清空会话并把 busy 归零', async () => {
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题', CONTEXT);
    useAssistantStore.getState().clear();
    expect(useAssistantStore.getState().messages).toHaveLength(0);
    expect(useAssistantStore.getState().busy).toBe(false);
  });

  it('remove 只删指定一条', async () => {
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题', CONTEXT);
    const replyId = useAssistantStore.getState().messages[1]?.id as string;
    useAssistantStore.getState().remove(replyId);
    expect(useAssistantStore.getState().messages).toHaveLength(1);
    expect(useAssistantStore.getState().messages[0]?.role).toBe('user');
  });
});

describe('未读标记与开关', () => {
  it('窗关着时收到回答 → unread 置真；打开即清', async () => {
    useAssistantStore.getState().setOpen(false);
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题', CONTEXT);
    expect(useAssistantStore.getState().unread).toBe(true);
    useAssistantStore.getState().setOpen(true);
    expect(useAssistantStore.getState().unread).toBe(false);
  });

  it('窗开着时收到回答不产生未读', async () => {
    useAssistantStore.getState().setOpen(true);
    setAssistantResponder(async () => makeAnswer());
    await useAssistantStore.getState().ask('问题', CONTEXT);
    expect(useAssistantStore.getState().unread).toBe(false);
  });
});

describe('默认 mock 回答器', () => {
  it('能跑完一轮并给出合规占位回答', async () => {
    await useAssistantStore.getState().ask('这一页讲什么？', CONTEXT);
    const state = useAssistantStore.getState();
    const reply = state.messages[1];
    expect(reply?.status).toBe('done');
    expect(reply?.text).toContain('mock');
    expect(reply?.text.length).toBeLessThanOrEqual(1200);
    expect(reply?.model).toBe('mock');
    expect((reply?.suggestions ?? []).length).toBeLessThanOrEqual(3);
    for (const suggestion of reply?.suggestions ?? []) {
      expect(suggestion.length).toBeLessThanOrEqual(30);
    }
  });
});
