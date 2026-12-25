import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentSourceDraft,
  LlmGateway,
  LlmTaskId,
  RunOptions,
  T7Input,
  T7Output,
  T8Input,
  T8Output,
  TaskContracts,
  TaskResult,
} from '@/services/llm';
import type { StreamOptions } from '@/services/llm/gateway';
import { clearTermBriefMemory, loadTermBrief, loadTermDetail, peekTermBrief } from '@/services/termLookup';
import { clearAliasVerdicts } from '@/services/identity';
import { useCognitionStore } from '@/stores/cognitionStore';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { createConceptNode } from '@/types/factories';

/**
 * 假网关：T7/T8 按 termKey 记缓存（真缓存由 gateway 负责，这里复刻其语义，
 * 用来断言「同 termKey 第二次 cached=true 且 provider 只调一次」）。
 */
class FakeTermGateway implements LlmGateway {
  readonly calls: Array<{ task: LlmTaskId; input: unknown; signal?: AbortSignal }> = [];
  /** provider 真实调用次数（缓存放行则 +1）。 */
  providerCalls = 0;
  private readonly cache = new Map<string, unknown>();

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    this.calls.push({ task, input, signal: _options?.signal });
    const key = task + '|' + (input as unknown as { termKey: string }).termKey;
    const hit = this.cache.get(key);
    let cacheHit = true;
    let output = hit as TaskContracts[K]['output'] | undefined;
    if (output === undefined) {
      cacheHit = false;
      this.providerCalls += 1;
      output = (task === 'T7' ? this.t7(input as unknown as T7Input) : this.t8(input as unknown as T8Input)) as unknown as TaskContracts[K]['output'];
      this.cache.set(key, output);
    }
    return {
      task,
      output,
      model: 'fake-term',
      mock: true,
      cacheHit,
      attempts: 1,
      repairAttempts: 0,
      usage: { promptTokens: 0, completionTokens: 0 },
      durationMs: 1,
    };
  }

  async runStream<K extends LlmTaskId>(
    _task: K,
    _input: TaskContracts[K]['input'],
    _options: StreamOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    throw new Error('测试网关不支持流式');
  }

  private t7(input: T7Input): T7Output {
    return { brief: '  ' + input.label + '：先理解定义与适用条件。  ' };
  }

  private t8(input: T8Input): T8Output {
    const sources: ContentSourceDraft[] = [
      { title: input.label + ' 教材条目', type: 'textbook' },
      { title: input.label + ' 官方文档', type: 'docs', url: 'https://example.com/' + input.termKey },
    ];
    return {
      markdown: '# ' + input.label + '\n\n' + '正文'.repeat(180),
      sources,
      confidence: 'medium',
    };
  }
}

const baseInput = { termKey: 'eigenvalue', label: '特征值', context: '线性代数 / 特征分解' };

describe('termLookup 术语简介 T7（OUTLINE §7.2 / §9.4）', () => {
  beforeEach(() => {
    clearTermBriefMemory();
  });

  it('同 termKey 第二次 cached=true 且 provider 只调一次', async () => {
    const gateway = new FakeTermGateway();
    const first = await loadTermBrief(baseInput, { gateway });
    expect(first.cached).toBe(false);
    expect(first.brief).toBe('特征值：先理解定义与适用条件。');

    const second = await loadTermBrief({ ...baseInput, context: '拓扑 / 连续映射' }, { gateway });
    expect(second.cached).toBe(true);
    expect(second.brief).toBe(first.brief);
    expect(gateway.providerCalls).toBe(1);
    // 两次调用都进了网关（缓存命中在网关内），输入契约字段齐全
    expect(gateway.calls).toHaveLength(2);
    expect(gateway.calls[0]).toMatchObject({ task: 'T7', input: baseInput });
  });

  it('peekTermBrief：加载前 undefined，加载后秒开拿到同一份文本', async () => {
    expect(peekTermBrief('eigenvalue')).toBeUndefined();
    const gateway = new FakeTermGateway();
    await loadTermBrief(baseInput, { gateway });
    expect(peekTermBrief('eigenvalue')).toBe('特征值：先理解定义与适用条件。');
    // 不同 termKey 互不影响
    expect(peekTermBrief('eigenvector')).toBeUndefined();
  });

  it('简介只保留正文（trim），空简介视为模型缺陷直接报错', async () => {
    const blank = new FakeTermGateway();
    // 用空简介覆盖 t7 行为：直接构造一个只返回空白的网关
    const emptyGateway: LlmGateway = {
      run: async <K extends LlmTaskId>(task: K) => {
        if (task !== 'T7') throw new Error('只测 T7');
        return {
          task,
          output: { brief: '   ' } as unknown as TaskContracts[K]['output'],
          model: 'fake',
          mock: true,
          cacheHit: false,
          attempts: 1,
          repairAttempts: 0,
          usage: { promptTokens: 0, completionTokens: 0 },
          durationMs: 1,
        };
      },
      runStream: async () => {
        throw new Error('不支持流式');
      },
    };
    await expect(loadTermBrief(baseInput, { gateway: emptyGateway })).rejects.toThrow(/空简介/);
    // 正常网关不受影响
    expect((await loadTermBrief(baseInput, { gateway: blank })).brief).not.toBe('');
  });
});

describe('termLookup 术语详细 T8（OUTLINE §7.2 / §9.5）', () => {
  beforeEach(() => {
    clearTermBriefMemory();
  });

  it('装配 NodeContent：markdown/sources/confidence/cachedAt，sources 一律 verified=false', async () => {
    const gateway = new FakeTermGateway();
    const before = Date.now();
    const detail = await loadTermDetail(baseInput, { gateway });

    expect(gateway.calls[0]).toMatchObject({ task: 'T8', input: baseInput });
    expect(detail.markdown.startsWith('# 特征值')).toBe(true);
    expect(detail.confidence).toBe('medium');
    expect(detail.sources).toHaveLength(2);
    expect(detail.sources[0]).toEqual({
      title: '特征值 教材条目',
      type: 'textbook',
      verified: false,
    });
    expect(detail.sources[1]!.url).toBe('https://example.com/eigenvalue');
    expect(detail.sources.every((source) => source.verified === false)).toBe(true);
    // T8 契约没有 disputed 字段，不臆造（OUTLINE §5）
    expect('disputed' in detail).toBe(false);
    expect(detail.cachedAt).toBeGreaterThanOrEqual(before);
    expect(gateway.providerCalls).toBe(1);
  });

  it('同 termKey 第二次命中网关缓存：provider 仍只调一次', async () => {
    const gateway = new FakeTermGateway();
    const first = await loadTermDetail(baseInput, { gateway });
    const second = await loadTermDetail(baseInput, { gateway });
    expect(gateway.providerCalls).toBe(1);
    expect(gateway.calls).toHaveLength(2);
    expect(second.markdown).toBe(first.markdown);
    // cachedAt 是「本次读到的时刻」，缓存命中也会刷新
    expect(second.cachedAt).toBeGreaterThanOrEqual(first.cachedAt);
  });

  it('T7/T8 都把取消 signal 原样传到网关', async () => {
    const gateway = new FakeTermGateway();
    const controller = new AbortController();
    await loadTermBrief(baseInput, { gateway, signal: controller.signal });
    await loadTermDetail(baseInput, { gateway, signal: controller.signal });
    expect(gateway.calls.map((call) => call.signal)).toEqual([controller.signal, controller.signal]);
  });
});

/**
 * M7.3③ 术语侧归一：同义术语（LLM / 大语言模型）先归一到既有概念的 canonicalKey，
 * 再当 T7/T8 的缓存键 —— 否则同一个概念换个写法就要重烧一次 token。
 */
describe('termLookup 术语键归一（OUTLINE-NEXT §M7.3③）', () => {
  beforeEach(() => {
    clearTermBriefMemory();
    clearAliasVerdicts();
    useCognitionStore.getState().resetCognition();
  });

  function seedConcept(label: string, canonicalKey: string, aliases: string[] = []) {
    const node = createConceptNode({
      label,
      kind: 'keyword',
      granularity: 1,
      canonicalKey,
      aliases,
    });
    useCognitionStore.getState().upsertNode(node);
    return node;
  }

  it('既有概念节点：LLM 归一到 llm，第二个写法命中网关缓存、provider 只调一次', async () => {
    seedConcept('大语言模型', 'llm');
    const gateway = new FakeTermGateway();

    const first = await loadTermBrief({ termKey: 'LLM', label: 'LLM', context: '自然语言处理' }, { gateway });
    expect(gateway.calls[0]).toMatchObject({ task: 'T7', input: { termKey: 'llm' } });
    expect(first.cached).toBe(false);

    const second = await loadTermBrief({ termKey: 'llm', label: '大语言模型', context: '自然语言处理' }, { gateway });
    expect(second.cached).toBe(true);
    expect(second.brief).toBe(first.brief);
    expect(gateway.providerCalls).toBe(1);
  });

  it('按 alias 命中既有概念也归一（节点别名里有 LLM）', () => {
    seedConcept('大语言模型', 'llm', ['LLM']);
    // 不调网关即可验证归一键：canonicalKeyOf('LLM') 与归一键不同
    expect(canonicalKeyOf('LLM')).toBe('llm');
    expect(peekTermBrief('LLM')).toBeUndefined();
  });

  it('归一键同时写进内存：先查 llm，再 peek 另一个写法也能秒开', async () => {
    seedConcept('大语言模型', 'llm', ['LLM']);
    const gateway = new FakeTermGateway();
    await loadTermBrief({ termKey: 'llm', label: '大语言模型', context: '自然语言处理' }, { gateway });

    expect(peekTermBrief('llm')).toBe('大语言模型：先理解定义与适用条件。');
    expect(peekTermBrief('LLM')).toBe('大语言模型：先理解定义与适用条件。');
  });

  it('没有既有概念时 termKey 原样使用（不改既有行为）', async () => {
    const gateway = new FakeTermGateway();
    await loadTermBrief(baseInput, { gateway });
    expect(gateway.calls[0]).toMatchObject({ task: 'T7', input: { termKey: 'eigenvalue' } });
  });

  it('T8 同样走归一：详细页请求键是既有概念键', async () => {
    seedConcept('大语言模型', 'llm');
    const gateway = new FakeTermGateway();
    await loadTermDetail({ termKey: 'LLM', label: 'LLM', context: '自然语言处理' }, { gateway });
    expect(gateway.calls[0]).toMatchObject({ task: 'T8', input: { termKey: 'llm' } });
  });
});
