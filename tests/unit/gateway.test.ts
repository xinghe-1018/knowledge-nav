import { describe, expect, it } from 'vitest';
import { LlmError, createLlmGateway } from '@/services/llm/gateway';
import { MemoryLlmCache, buildCacheKey } from '@/services/llm/cache';
import { CostLedger } from '@/services/llm/cost';
import { buildMockOutput } from '@/services/llm/mock/fixtures';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { CompletionRequest, CompletionResponse, LlmProvider } from '@/services/llm/providers/types';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';
import type { Settings } from '@/types';

/** script 里每一项要么是模型输出对象，要么是 provider 抛出的错误。 */
type Scripted = object | Error;

class ScriptedProvider implements LlmProvider {
  readonly kind = 'ai-sdk' as const;
  calls = 0;

  constructor(private readonly script: Scripted[]) {}

  async complete(_request: CompletionRequest): Promise<CompletionResponse> {
    const item = this.script[Math.min(this.calls, this.script.length - 1)];
    this.calls += 1;
    if (item instanceof Error) throw item;
    return {
      object: item,
      rawText: JSON.stringify(item),
      model: 'test-model',
      promptTokens: 10,
      completionTokens: 20,
      durationMs: 1,
    };
  }
}

/** 模拟 AI SDK 未产出可解析对象（schema 校验在 SDK 内部失败）。 */
function noObjectError(text = '这不是 JSON'): Error {
  return Object.assign(new Error('No object generated'), { name: 'AI_NoObjectGeneratedError', text });
}

function httpError(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { statusCode: status });
}

const T1_INPUT = { direction: '机器学习' };
const VALID_T1 = buildMockOutput('T1', T1_INPUT) as object;

function t5Input(excludeLabels: string[] = []) {
  return {
    node: { label: '梯度下降', canonicalKey: '梯度下降', granularity: 2 },
    masterySummary: '模糊',
    excludeLabels,
    count: 5,
  };
}

function makeGateway(
  provider: LlmProvider,
  options: { settings?: Partial<Settings>; cache?: MemoryLlmCache; ledger?: CostLedger; sleeps?: number[] } = {},
) {
  const sleeps = options.sleeps ?? [];
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    mockMode: false,
    model: 'test-model',
    ...options.settings,
  };
  return {
    sleeps,
    gateway: createLlmGateway({
      getSettings: () => settings,
      cache: options.cache ?? new MemoryLlmCache(),
      ledger: options.ledger ?? new CostLedger(),
      aiSdkProviderFactory: () => provider,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
    }),
  };
}

describe('llmGateway 校验 / 重试 / 缓存（OUTLINE §7.1）', () => {
  it('首次未产出对象时修复重试成功', async () => {
    const provider = new ScriptedProvider([noObjectError(), VALID_T1]);
    const { gateway } = makeGateway(provider);
    const result = await gateway.run('T1', T1_INPUT);
    expect(provider.calls).toBe(2);
    expect(result.attempts).toBe(2);
    expect(result.repairAttempts).toBe(1);
    expect(result.output.subDirections.length).toBeGreaterThanOrEqual(6);
  });

  it('schema 合法但跨字段不合法（T5 排除历史候选）也会修复重试', async () => {
    const excluded = '被排除的候选';
    const badT5 = buildMockOutput('T5', t5Input()) as { items: Array<{ label: string }> };
    badT5.items[0] = { ...badT5.items[0], label: excluded };
    const goodT5 = buildMockOutput('T5', t5Input()) as object;
    const provider = new ScriptedProvider([badT5, goodT5]);
    const { gateway } = makeGateway(provider);
    const result = await gateway.run('T5', t5Input([excluded]));
    expect(provider.calls).toBe(2);
    expect(result.repairAttempts).toBe(1);
    expect(result.output.items.map((item) => item.label)).not.toContain(excluded);
  });

  it('连续不合法时抛 invalid_output（修复重试 ≤2）', async () => {
    const provider = new ScriptedProvider([noObjectError(), noObjectError(), noObjectError()]);
    const { gateway } = makeGateway(provider);
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'invalid_output' });
    expect(provider.calls).toBe(3); // 1 次原始 + 2 次修复
  });

  it('输入不合法直接抛 invalid_input，不调用模型', async () => {
    const provider = new ScriptedProvider([VALID_T1]);
    const { gateway } = makeGateway(provider);
    await expect(gateway.run('T1', { direction: '' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(provider.calls).toBe(0);
  });

  it('5xx 按指数退避重试 2 次后成功', async () => {
    const provider = new ScriptedProvider([httpError(500), httpError(503), VALID_T1]);
    const { gateway, sleeps } = makeGateway(provider);
    const result = await gateway.run('T1', T1_INPUT);
    expect(provider.calls).toBe(3);
    expect(result.attempts).toBe(3);
    expect(sleeps).toEqual([250, 500]);
  });

  it('401 不重试，抛 auth 错误', async () => {
    const provider = new ScriptedProvider([httpError(401)]);
    const { gateway, sleeps } = makeGateway(provider);
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'auth' });
    expect(provider.calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('超时抛 timeout 错误', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const provider = new ScriptedProvider([timeout]);
    const { gateway } = makeGateway(provider);
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('外部取消抛 aborted（靠 signal.aborted 判定，不依赖错误 name）', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'Error' });
    const provider = new ScriptedProvider([abort]);
    const { gateway, sleeps } = makeGateway(provider);
    const controller = new AbortController();
    controller.abort();
    await expect(
      gateway.run('T1', T1_INPUT, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(provider.calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('可缓存任务第二次命中缓存，不再调用模型', async () => {
    const provider = new ScriptedProvider([VALID_T1]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });
    const first = await gateway.run('T1', T1_INPUT);
    const second = await gateway.run('T1', T1_INPUT);
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(provider.calls).toBe(1);
    expect(second.output).toEqual(first.output);
  });

  it('缓存脏数据（schema 曾变更）会失效并重新生成', async () => {
    const cache = new MemoryLlmCache();
    const key = buildCacheKey('T1', canonicalKeyOf('机器学习') + ':d0', 'test-model');
    cache.set(key, { subDirections: [] }); // 旧 schema 的坏数据（无 leaf）
    const provider = new ScriptedProvider([VALID_T1]);
    const { gateway } = makeGateway(provider, { cache });
    const result = await gateway.run('T1', T1_INPUT);
    expect(result.cacheHit).toBe(false);
    expect(provider.calls).toBe(1);
    expect(result.output.subDirections.length).toBeGreaterThanOrEqual(6);
  });

  it('T1 深度到顶返回 leaf 且子方向为空（§6.7 方向细分边界）', async () => {
    const leafOut = buildMockOutput('T1', { direction: '机器学习', depth: 3 }) as object;
    const provider = new ScriptedProvider([leafOut]);
    const { gateway } = makeGateway(provider);
    const result = await gateway.run('T1', { direction: '机器学习', depth: 3 });
    expect(result.output.leaf).toBe(true);
    expect(result.output.subDirections).toEqual([]);
  });

  it('T1 缓存键含 depth：depth0 与 depth3 不撞键（§6.7）', async () => {
    const leafOut = buildMockOutput('T1', { direction: '机器学习', depth: 3 }) as object;
    const provider = new ScriptedProvider([VALID_T1, leafOut]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });
    const shallow = await gateway.run('T1', { direction: '机器学习', depth: 0 });
    const deep = await gateway.run('T1', { direction: '机器学习', depth: 3 });
    expect(shallow.cacheHit).toBe(false);
    expect(deep.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
    expect(deep.output.leaf).toBe(true);
  });

  it('T1 缓存键含 maxDepth：同方向同 depth、不同 maxDepth 不撞键（§6.7）', async () => {
    const direction = '机器学习';
    const out3 = buildMockOutput('T1', { direction, depth: 2, maxDepth: 3 }) as object;
    const out4 = buildMockOutput('T1', { direction, depth: 2, maxDepth: 4 }) as object;
    const provider = new ScriptedProvider([out3, out4]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });
    const first = await gateway.run('T1', { direction, depth: 2, maxDepth: 3 });
    const second = await gateway.run('T1', { direction, depth: 2, maxDepth: 4 });
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
  });

  it('T6 缓存键含 corrections：纠错后不命中旧缓存（§6.7/§8）', async () => {
    const base = { label: '梯度下降', canonicalKey: canonicalKeyOf('梯度下降'), granularity: 2, parentPath: [] };
    const out0 = buildMockOutput('T6', base) as object;
    const out1 = buildMockOutput('T6', { ...base, corrections: ['不要说绝对收敛'] }) as object;
    const provider = new ScriptedProvider([out0, out1]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });
    const first = await gateway.run('T6', base);
    const second = await gateway.run('T6', { ...base, corrections: ['不要说绝对收敛'] });
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
    expect(second.output.markdown).toContain('不要说绝对收敛');
  });

  it('不可缓存任务（T5）每次都会调用模型', async () => {
    const validT5 = buildMockOutput('T5', t5Input()) as object;
    const provider = new ScriptedProvider([validT5]);
    const { gateway } = makeGateway(provider);
    await gateway.run('T5', t5Input());
    await gateway.run('T5', t5Input());
    expect(provider.calls).toBe(2);
  });

  it('记账：token 累加、缓存命中记 0 token', async () => {
    const provider = new ScriptedProvider([VALID_T1]);
    const ledger = new CostLedger();
    const { gateway } = makeGateway(provider, { ledger });
    await gateway.run('T1', T1_INPUT);
    await gateway.run('T1', T1_INPUT);
    const totals = ledger.totals();
    expect(totals.calls).toBe(2);
    expect(totals.cacheHits).toBe(1);
    expect(totals.promptTokens).toBe(10);
    expect(totals.completionTokens).toBe(20);
  });

  it('LlmError 保留 lastRaw 便于排障', async () => {
    const provider = new ScriptedProvider([{ oops: 1 }]);
    const { gateway } = makeGateway(provider);
    const error = await gateway.run('T1', T1_INPUT).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).lastRaw).toBe('{"oops":1}');
  });
});

describe('T1 换一批的缓存键与跳过缓存（M10.4 / OUTLINE-M10 §3.4.2）', () => {
  const EXCLUDE_3 = ['监督学习', '无监督学习', '强化学习'];

  it('refreshIndex 进缓存键：换一批不命中首批缓存，同批再来才命中', async () => {
    const firstOut = buildMockOutput('T1', T1_INPUT) as object;
    const refreshedOut = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 }) as object;
    const provider = new ScriptedProvider([firstOut, refreshedOut]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });

    const first = await gateway.run('T1', T1_INPUT);
    const refreshed = await gateway.run('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 });
    expect(first.cacheHit).toBe(false);
    expect(refreshed.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
    expect(refreshed.output).toEqual(refreshedOut);

    const again = await gateway.run('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 });
    expect(again.cacheHit).toBe(true);
    expect(provider.calls).toBe(2);
  });

  it('excludeLabels 数量进缓存键：同方向同批号、排除清单变长也不撞键', async () => {
    const small = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 }) as object;
    const large = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: [...EXCLUDE_3, '半监督学习', '迁移学习', '联邦学习'], refreshIndex: 1 }) as object;
    const provider = new ScriptedProvider([small, large]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });

    const a = await gateway.run('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 });
    const b = await gateway.run('T1', { ...T1_INPUT, excludeLabels: [...EXCLUDE_3, '半监督学习', '迁移学习', '联邦学习'], refreshIndex: 1 });
    expect(a.cacheHit).toBe(false);
    expect(b.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
  });

  it('bypassCache 跳过缓存：H5 重试那一次真的重新调模型', async () => {
    const out = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 }) as object;
    const provider = new ScriptedProvider([out]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });
    const input = { ...T1_INPUT, excludeLabels: EXCLUDE_3, refreshIndex: 1 };

    const first = await gateway.run('T1', input);
    const forced = await gateway.run('T1', input, { bypassCache: true });
    expect(first.cacheHit).toBe(false);
    expect(forced.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
  });

  it('换批输入也照常过排除校验：模型返回已看过的子方向会被挡', async () => {
    const leaked = buildMockOutput('T1', T1_INPUT) as object; // 含「监督学习」，与排除清单冲突
    const provider = new ScriptedProvider([leaked]);
    const { gateway } = makeGateway(provider);
    const error = await gateway
      .run('T1', { ...T1_INPUT, excludeLabels: ['监督学习'], refreshIndex: 1 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as Error).message).toContain('排除清单');
  });
});
