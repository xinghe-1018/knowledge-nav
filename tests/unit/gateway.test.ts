import { describe, expect, it, vi } from 'vitest';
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
const T6_INPUT = { label: '梯度下降', canonicalKey: canonicalKeyOf('梯度下降'), granularity: 2, parentPath: [] };
const VALID_T6 = buildMockOutput('T6', T6_INPUT) as { markdown: string };

function responseOf(object: object): CompletionResponse {
  return {
    object,
    rawText: JSON.stringify(object),
    model: 'test-model',
    promptTokens: 10,
    completionTokens: 20,
    durationMs: 1,
  };
}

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
  options: {
    settings?: Partial<Settings>;
    cache?: MemoryLlmCache;
    ledger?: CostLedger;
    sleeps?: number[];
    sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
    attemptTimeoutMs?: number;
    totalTimeoutMs?: number;
  } = {},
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
      sleep: options.sleepImpl ?? (async (ms: number) => {
        sleeps.push(ms);
      }),
      attemptTimeoutMs: options.attemptTimeoutMs,
      totalTimeoutMs: options.totalTimeoutMs,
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
    // 已取消的请求连网络都不应发起。
    expect(provider.calls).toBe(0);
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

  it('缓存命中仍复核跨字段契约：canonicalKey 错的缓存会被丢弃并重新生成', async () => {
    const cache = new MemoryLlmCache();
    const provider = new ScriptedProvider([VALID_T1]);
    const { gateway } = makeGateway(provider, { cache });
    const setSpy = vi.spyOn(cache, 'set');
    await gateway.run('T1', T1_INPUT);
    const key = String(setSpy.mock.calls[0]?.[0]);
    const bad = structuredClone(VALID_T1) as { subDirections: Array<{ label: string; canonicalKey: string }> };
    bad.subDirections[0].canonicalKey = '错键';
    cache.set(key, bad);

    const regenerated = await gateway.run('T1', T1_INPUT);
    expect(regenerated.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
    expect(regenerated.output.subDirections[0].canonicalKey).toBe(canonicalKeyOf(regenerated.output.subDirections[0].label));

    const again = await gateway.run('T1', T1_INPUT);
    expect(again.cacheHit).toBe(true);
    expect(provider.calls).toBe(2);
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

describe('并发合并、按调用方取消、总期限与失败记账', () => {
  function pendingProvider(onRequest?: (signal: AbortSignal | undefined) => void): {
    provider: LlmProvider;
    complete: ReturnType<typeof vi.fn>;
    resolve: (response: CompletionResponse) => void;
    reject: (error: unknown) => void;
  } {
    let resolve!: (response: CompletionResponse) => void;
    let reject!: (error: unknown) => void;
    const complete = vi.fn((request: CompletionRequest) => {
      onRequest?.(request.signal);
      return new Promise<CompletionResponse>((ok, fail) => {
        resolve = ok;
        reject = fail;
        request.signal?.addEventListener('abort', () => fail(request.signal?.reason), { once: true });
      });
    });
    return {
      provider: { kind: 'ai-sdk', complete },
      complete,
      resolve: (response) => resolve(response),
      reject: (error) => reject(error),
    };
  }

  it('同一时刻相同请求只调一次 provider，完成后才写缓存', async () => {
    const deferred = pendingProvider();
    const { gateway } = makeGateway(deferred.provider);
    const firstPromise = gateway.run('T1', T1_INPUT);
    const secondPromise = gateway.run('T1', T1_INPUT);
    expect(deferred.complete).toHaveBeenCalledTimes(1);
    deferred.resolve(responseOf(VALID_T1));
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(false);
    expect(second.output).toEqual(first.output);
    const cached = await gateway.run('T1', T1_INPUT);
    expect(cached.cacheHit).toBe(true);
    expect(deferred.complete).toHaveBeenCalledTimes(1);
  });

  it('取消一个等待者不影响另一个；最后一个等待者取消才中止共享请求', async () => {
    let providerSignal: AbortSignal | undefined;
    const deferred = pendingProvider((signal) => {
      providerSignal = signal;
    });
    const ledger = new CostLedger();
    const { gateway } = makeGateway(deferred.provider, { ledger });
    const a = new AbortController();
    const b = new AbortController();
    const pA = gateway.run('T1', T1_INPUT, { signal: a.signal });
    const pB = gateway.run('T1', T1_INPUT, { signal: b.signal });
    expect(deferred.complete).toHaveBeenCalledTimes(1);
    a.abort();
    await expect(pA).rejects.toMatchObject({ code: 'aborted', attempts: 0 });
    expect(providerSignal?.aborted).toBe(false);
    deferred.resolve(responseOf(VALID_T1));
    await expect(pB).resolves.toMatchObject({ cacheHit: false });
    expect(deferred.complete).toHaveBeenCalledTimes(1);
    expect(ledger.totals().failedCalls).toBe(0);

    const c = new AbortController();
    const pending = gateway.run('T1', { direction: '强化学习' }, { signal: c.signal });
    expect(deferred.complete).toHaveBeenCalledTimes(2);
    c.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted', attempts: 0 });
    await vi.waitFor(() => expect(ledger.totals().failedCalls).toBe(1));
    expect(providerSignal?.aborted).toBe(true);
    expect(ledger.list().at(-1)).toMatchObject({ outcome: 'aborted', errorCode: 'aborted' });
  });

  it('并发流式请求共用一条流；晚到订阅者先收到已有快照', async () => {
    const firstSnapshot = VALID_T6.markdown.slice(0, 10);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const stream = vi.fn(async () => {
      calls += 1;
      async function* partials() {
        yield { markdown: firstSnapshot };
        await gate;
        yield { markdown: VALID_T6.markdown };
      }
      return { partials: partials(), response: Promise.resolve(responseOf(VALID_T6)) };
    });
    const provider: LlmProvider = { kind: 'ai-sdk', complete: vi.fn(), completeStream: stream };
    const { gateway } = makeGateway(provider);
    const seenA: string[] = [];
    const seenB: string[] = [];
    const pA = gateway.runStream('T6', T6_INPUT, { onDelta: (snapshot) => seenA.push(snapshot) });
    await vi.waitFor(() => expect(seenA).toEqual([firstSnapshot]));
    const pB = gateway.runStream('T6', T6_INPUT, { onDelta: (snapshot) => seenB.push(snapshot) });
    expect(seenB).toEqual([firstSnapshot]);
    expect(stream).toHaveBeenCalledTimes(1);
    release();
    const [a, b] = await Promise.all([pA, pB]);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(a.output).toEqual(b.output);
    expect(seenA.at(-1)).toBe(VALID_T6.markdown);
    expect(seenB.at(-1)).toBe(VALID_T6.markdown);
    expect(calls).toBe(1);
  });

  it('总期限中止正在进行的尝试并返回 timeout', async () => {
    const ledger = new CostLedger();
    const complete = vi.fn((request: CompletionRequest) => new Promise<CompletionResponse>((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true });
    }));
    const { gateway } = makeGateway({ kind: 'ai-sdk', complete }, { ledger, attemptTimeoutMs: 5_000, totalTimeoutMs: 20 });
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'timeout' });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(ledger.totals().failedCalls).toBe(1);
    expect(ledger.list()[0]).toMatchObject({ outcome: 'error', errorCode: 'timeout' });
  });

  it('调用方有 signal 但未取消时，内部单次尝试超时仍归类 timeout（不误报 aborted）', async () => {
    const complete = vi.fn((request: CompletionRequest) => new Promise<CompletionResponse>((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true });
    }));
    const { gateway } = makeGateway({ kind: 'ai-sdk', complete }, { attemptTimeoutMs: 20, totalTimeoutMs: 5_000 });
    const controller = new AbortController();
    await expect(
      gateway.run('T1', T1_INPUT, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(controller.signal.aborted).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('总期限会打断退避等待，不再续跑下一轮', async () => {
    const provider = new ScriptedProvider([httpError(503)]);
    const sleepImpl = vi.fn((_ms: number, signal?: AbortSignal) => new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const ledger = new CostLedger();
    const { gateway } = makeGateway(provider, { ledger, sleepImpl, attemptTimeoutMs: 5_000, totalTimeoutMs: 20 });
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'timeout' });
    expect(provider.calls).toBe(1);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl.mock.calls[0]?.[0]).toBe(250);
    expect(ledger.totals().failedCalls).toBe(1);
    expect(ledger.list()[0]).toMatchObject({ outcome: 'error', errorCode: 'timeout' });
  });

  it('provider 无视 signal 迟到返回的成功响应绝不写缓存', async () => {
    let release!: (response: CompletionResponse) => void;
    const complete = vi.fn((_request: CompletionRequest) => {
      if (complete.mock.calls.length === 1) {
        return new Promise<CompletionResponse>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(responseOf(VALID_T1));
    });
    const ledger = new CostLedger();
    const { gateway } = makeGateway({ kind: 'ai-sdk', complete }, { ledger });
    const controller = new AbortController();
    const pending = gateway.run('T1', T1_INPUT, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    release(responseOf(VALID_T1));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(ledger.totals().failedCalls).toBe(1);
    const fresh = await gateway.run('T1', T1_INPUT);
    expect(fresh.cacheHit).toBe(false);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('校验失败也结账：一次失败只记一条，并保留已消耗的 token', async () => {
    const provider = new ScriptedProvider([{ oops: 1 }]);
    const ledger = new CostLedger();
    const { gateway } = makeGateway(provider, { ledger });
    await expect(gateway.run('T1', T1_INPUT)).rejects.toMatchObject({ code: 'invalid_output' });
    expect(provider.calls).toBe(3);
    expect(ledger.totals()).toEqual({ calls: 1, cacheHits: 0, failedCalls: 1, promptTokens: 30, completionTokens: 60 });
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.list()[0]).toMatchObject({ task: 'T1', outcome: 'error', errorCode: 'invalid_output' });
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

  it('excludeLabels 内容进缓存键：同长度不同排除清单不共享缓存', async () => {
    const excludeA = ['监督学习'];
    const excludeB = ['强化学习'];
    const outA = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: excludeA, refreshIndex: 1 }) as object;
    const outB = buildMockOutput('T1', { ...T1_INPUT, excludeLabels: excludeB, refreshIndex: 1 }) as object;
    const provider = new ScriptedProvider([outA, outB]);
    const cache = new MemoryLlmCache();
    const { gateway } = makeGateway(provider, { cache });

    const a = await gateway.run('T1', { ...T1_INPUT, excludeLabels: excludeA, refreshIndex: 1 });
    const b = await gateway.run('T1', { ...T1_INPUT, excludeLabels: excludeB, refreshIndex: 1 });
    expect(a.cacheHit).toBe(false);
    expect(b.cacheHit).toBe(false);
    expect(provider.calls).toBe(2);
    expect(b.output).toEqual(outB);
  });

  it('T10 自检结果可缓存：同一正文第二次直接命中', async () => {
    const input = { markdown: '梯度下降是一阶优化算法。'.repeat(10), confidence: 'high' as const };
    const provider = new ScriptedProvider([{ issues: [], pass: true }]);
    const { gateway } = makeGateway(provider);
    const first = await gateway.run('T10', input);
    const second = await gateway.run('T10', input);
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(provider.calls).toBe(1);
    expect(second.output).toEqual({ issues: [], pass: true });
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
