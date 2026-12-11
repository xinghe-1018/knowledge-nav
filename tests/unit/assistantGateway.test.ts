/**
 * M9 Phase 2：T12 真实接线（助手模型设置 + AssistantResponder → 网关 T12）。
 * mock 模式下走完整 runStream 路径，验证流式/契约/history 裁剪/错误不吞。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zT12Input, zT12Output, TASK_SPECS } from '@/services/llm/contracts';
import { LlmError, type LlmGateway } from '@/services/llm/gateway';
import type { AssistantContext } from '@/services/assistant/context';
import { assistantSettings, createAssistantGateway } from '@/services/assistant/settings';
import {
  installAssistantResponder,
  isAssistantResponderInstalled,
  respondWithT12,
  toT12Context,
  toT12History,
  toT12Input,
  uninstallAssistantResponder,
} from '@/services/assistant/assistantGateway';
import { useSettingsStore } from '@/stores/settingsStore';

const nodeContext: AssistantContext = {
  route: '/node/n1',
  nodeId: 'n1',
  nodeLabel: '梯度下降',
  nodeKey: '梯度下降',
  markdown: '# 梯度下降\n\n它沿着负梯度方向更新参数。',
  pathLabels: ['机器学习', '优化'],
};

function resetSettings(): void {
  useSettingsStore.getState().reset();
}

beforeEach(resetSettings);
afterEach(() => {
  uninstallAssistantResponder();
  resetSettings();
});

describe('assistantSettings：助手字段覆盖主模型、空值回退', () => {
  it('助手字段为空时完全沿用主模型', () => {
    const settings = useSettingsStore.getState();
    expect(assistantSettings()).toMatchObject({
      provider: settings.provider,
      baseUrl: settings.baseUrl,
      model: settings.model,
      apiKey: settings.apiKey,
    });
    expect(assistantSettings().mockMode).toBe(settings.mockMode);
  });

  it('非空助手字段覆盖对应主字段，接口 key 留空则回退主 key', () => {
    useSettingsStore.getState().update({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-main-secret',
      assistantProvider: 'openai',
      assistantBaseUrl: 'https://assistant.example/v1',
      assistantModel: 'assistant-model-x',
      assistantApiKey: '',
    });
    const resolved = assistantSettings();
    expect(resolved.provider).toBe('openai');
    expect(resolved.baseUrl).toBe('https://assistant.example/v1');
    expect(resolved.model).toBe('assistant-model-x');
    expect(resolved.apiKey).toBe('sk-main-secret');
  });

  it('助手单独密钥优先于主密钥', () => {
    useSettingsStore.getState().update({ apiKey: 'sk-main', assistantApiKey: 'sk-assistant' });
    expect(assistantSettings().apiKey).toBe('sk-assistant');
  });

  it('mockMode 跟随主设置（助手不单独开关 mock）', () => {
    useSettingsStore.getState().update({ mockMode: true });
    expect(assistantSettings().mockMode).toBe(true);
    expect(createAssistantGateway().run).toBeTypeOf('function');
  });
});

describe('toT12Input：上下文与历史裁剪', () => {
  it('context 只保留契约字段，route 必带', () => {
    const context = toT12Context(nodeContext);
    expect(context).toEqual({
      route: '/node/n1',
      nodeId: 'n1',
      nodeLabel: '梯度下降',
      nodeKey: '梯度下降',
      markdown: nodeContext.markdown,
      pathLabels: ['机器学习', '优化'],
    });
    expect(zT12Input.safeParse({ question: '为什么？', context }).success).toBe(true);
  });

  it('history 只送最近 16 条、每条 ≤4000 字、空文本丢弃', () => {
    const history = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: index === 19 ? 'x'.repeat(5000) : 'Q' + index,
    }));
    history.push({ role: 'user', text: '   ' });
    const capped = toT12History(history);
    expect(capped).toHaveLength(16);
    expect(capped[15].text).toHaveLength(4000);
    expect(capped.every((item) => item.text.trim().length > 0)).toBe(true);
  });

  it('question 前后空白被裁掉，空 context 不写键', () => {
    const input = toT12Input({
      question: '  这一页在讲什么？  ',
      history: [],
      onDelta: () => undefined,
      signal: new AbortController().signal,
    });
    expect(input.question).toBe('这一页在讲什么？');
    expect('context' in input).toBe(false);
    expect(input.history).toEqual([]);
  });
});

describe('T12 契约登记', () => {
  it('temperature 0.5、不缓存、有流式提取器', () => {
    expect(TASK_SPECS.T12.temperature).toBe(0.5);
    expect(TASK_SPECS.T12.cacheable).toBe(false);
    expect(TASK_SPECS.T12.streamTextOf).toBeTypeOf('function');
  });

  it('zT12Output 拒空白 answer、suggestions 默认空数组', () => {
    expect(zT12Output.safeParse({ answer: '   ' }).success).toBe(false);
    const parsed = zT12Output.safeParse({ answer: '先看定义。' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.suggestions).toEqual([]);
      expect(parsed.data.usedContext).toBe(false);
      expect(parsed.data.disputed).toBe(false);
    }
  });

  it('zT12Input 拒空 question 与超长 history', () => {
    expect(zT12Input.safeParse({ question: '' }).success).toBe(false);
    expect(
      zT12Input.safeParse({
        question: '问',
        history: Array.from({ length: 17 }, () => ({ role: 'user', text: 'x' })),
      }).success,
    ).toBe(false);
  });
});

describe('respondWithT12：mock 模式走完整网关 runStream', () => {
  it('流式回调递增，终态对齐 zT12Output，model 标 mock', async () => {
    const snapshots: string[] = [];
    const answer = await respondWithT12({
      question: '梯度下降为什么需要学习率？',
      context: nodeContext,
      history: [],
      onDelta: (text) => snapshots.push(text),
      signal: new AbortController().signal,
    });
    expect(snapshots.length).toBeGreaterThan(1);
    expect(snapshots[snapshots.length - 1].length).toBeLessThanOrEqual(answer.answer.length);
    expect(answer.model).toBe('mock');
    expect(answer.answer).toContain('梯度下降');
    expect((answer.suggestions ?? []).length).toBeGreaterThan(0);
    expect(answer.usedContext).toBe(true);
    expect(zT12Output.safeParse({ ...answer, answer: answer.answer }).success).toBe(true);
  });

  it('没有页面上下文时 usedContext 为 false', async () => {
    const answer = await respondWithT12({
      question: '这一页在讲什么？',
      history: [],
      onDelta: () => undefined,
      signal: new AbortController().signal,
    });
    expect(answer.usedContext).toBe(false);
  });

  it('网关错误原样抛给调用方（不吞）', async () => {
    const failing: LlmGateway = {
      run: async () => {
        throw new Error('unused');
      },
      runStream: async () => {
        throw new LlmError('network', 'T12', 1, '网络连接失败：mock');
      },
    };
    await expect(
      respondWithT12(
        { question: '问', history: [], onDelta: () => undefined, signal: new AbortController().signal },
        failing,
      ),
    ).rejects.toThrow('网络连接失败');
  });

  it('取消信号让网关以 aborted 失败（store 侧据此保留已收文本）', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      respondWithT12({
        question: '问',
        history: [],
        onDelta: () => undefined,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});

describe('installAssistantResponder：幂等挂载/卸载', () => {
  it('挂载后 isAssistantResponderInstalled 为 true，重复挂载不抛错，卸载回到 mock', () => {
    expect(isAssistantResponderInstalled()).toBe(false);
    installAssistantResponder();
    installAssistantResponder();
    expect(isAssistantResponderInstalled()).toBe(true);
    uninstallAssistantResponder();
    expect(isAssistantResponderInstalled()).toBe(false);
  });
});
