import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LlmGateway,
  LlmTaskId,
  RunOptions,
  StreamOptions,
  T9Input,
  T9Output,
  TaskContracts,
  TaskResult,
} from '@/services/llm';
import {
  ALIAS_VERDICT_STORAGE_KEY,
  MAX_NODE_ALIASES,
  SAME_LABEL_RETRY_MS,
  appendAlias,
  canonicalKeyIfExisting,
  clearAliasVerdicts,
  findExistingConcept,
  readAliasVerdict,
  resolveConceptIdentity,
  resolveConceptNodeWithAliases,
} from '@/services/identity';
import { PROMPT_VERSION } from '@/lib/constants';
import { resolveOrCreateConceptNode } from '@/services/measurement';
import { mockT9 } from '@/services/llm/mock/fixtures';
import { canonicalKeyOf, normalizeLabel } from '@/lib/canonicalKey';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { ConceptNode } from '@/types';
import { createConceptNode } from '@/types/factories';

/**
 * M7.3 概念同一性判定：三层（确定性 → 判决缓存 → T9）与别名复用。
 * 这些都是「改前失败」的用例：旧代码只比 canonicalKey，同义写法会造出两个孤立节点。
 */

/** 只实现 T9 的假网关：按构造时的映射回答别名判定，绝不发网络。 */
class FakeT9Gateway implements LlmGateway {
  readonly calls: T9Input[] = [];
  private readonly answers: Map<string, string | null>;
  private readonly certain: boolean;
  private readonly delayMs: number;
  private readonly failure: Error | null;

  constructor(
    answers: Record<string, string | null> = {},
    opts: { certain?: boolean; delayMs?: number; failure?: Error } = {},
  ) {
    this.answers = new Map(Object.entries(answers));
    this.certain = opts.certain ?? true;
    this.delayMs = opts.delayMs ?? 0;
    this.failure = opts.failure ?? null;
  }

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (task !== 'T9') throw new Error('测试网关只实现 T9，收到：' + task);
    const t9Input = input as unknown as T9Input;
    this.calls.push(t9Input);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.failure !== null) throw this.failure;
    const output: T9Output = {
      aliases: t9Input.newLabels.map((newLabel) => ({
        newLabel,
        existingCanonicalKey: this.answers.get(newLabel) ?? null,
        certain: this.certain,
      })),
    };
    return {
      task,
      output: output as unknown as TaskContracts[K]['output'],
      model: 'fake-t9',
      mock: true,
      cacheHit: false,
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
}

function seedNode(input: {
  label: string;
  canonicalKey?: string;
  aliases?: string[];
  granularity?: number;
}): ConceptNode {
  const node = createConceptNode({
    label: input.label,
    kind: 'keyword',
    granularity: input.granularity ?? 1,
    canonicalKey: input.canonicalKey ?? canonicalKeyOf(input.label),
    aliases: input.aliases ?? [],
  });
  useCognitionStore.getState().upsertNode(node);
  return node;
}

function nodes(): ConceptNode[] {
  return Object.values(useCognitionStore.getState().nodes);
}

/** 内存版 localStorage（vitest 默认 node 环境没有它）。返回底层数据表，便于直接断言写入内容。 */
function installMemoryStorage(): Map<string, string> {
  const data = new Map<string, string>();
  const stub = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
  (globalThis as { localStorage?: unknown }).localStorage = stub;
  return data;
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  clearAliasVerdicts();
  (globalThis as { localStorage?: unknown }).localStorage = undefined;
});

/**
 * 注意：'LLM' 的 canonicalKeyOf 正好是 'llm'，会和「大语言模型(key=llm)」在确定性层直接命中，
 * 走不到 T9。所以要测 T9 层，新写法必须用归一后不同的字符串——'大型语言模型'。
 */
const ALIAS_LABEL = '大型语言模型';

describe('确定性层：canonicalKey / label / aliases（0 token）', () => {
  it('canonicalKey 精确命中：via=key，不调网关', () => {
    const node = seedNode({ label: '大语言模型' });
    const found = findExistingConcept('大语言模型');
    expect(found).not.toBeNull();
    expect(found?.nodeId).toBe(node.id);
    expect(found?.reused).toBe(true);
    expect(found?.via).toBe('key');
  });

  it('canonicalKey 不一致但 label 归一一致：via=label（旧代码在这里会造重复节点）', () => {
    // 导入/迁移来的节点：canonicalKey 是人给的英文键，与 label 推出的键不同
    const node = seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const found = findExistingConcept('大语言模型');
    expect(found?.via).toBe('label');
    expect(found?.nodeId).toBe(node.id);
  });

  it('命中已有节点的 aliases：via=alias', () => {
    const node = seedNode({ label: '大语言模型', canonicalKey: 'llm', aliases: ['LLM', 'large language model'] });
    const found = findExistingConcept('Large-Language Model');
    expect(found?.via).toBe('alias');
    expect(found?.nodeId).toBe(node.id);
    // 大小写/空格/连字符差异不算新概念
    expect(normalizeLabel('Large-Language Model')).toBe(normalizeLabel('large language model'));
  });

  it('没有既有节点 / 空 label 时返回 null（不抛错）', () => {
    expect(findExistingConcept('梯度下降')).toBeNull();
    expect(findExistingConcept('   ')).toBeNull();
    seedNode({ label: '梯度下降' });
    expect(findExistingConcept('   ')).toBeNull();
  });

  it('canonicalKeyIfExisting：命中返回既有键，否则 null', () => {
    const node = seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    expect(canonicalKeyIfExisting('大语言模型')).toBe(node.canonicalKey);
    expect(canonicalKeyIfExisting('SVM')).toBeNull();
  });
});

describe('T9 层：别名复用与保守新建', () => {
  it('T9 判 certain 别名：复用既有节点、把新写法记进 aliases、追加父路径', async () => {
    const existing = seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const parent = seedNode({ label: '自然语言处理', canonicalKey: 'nlp' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: existing.canonicalKey });

    const result = await resolveConceptNodeWithAliases({
      label: ALIAS_LABEL,
      granularity: 2,
      parentNodeId: parent.id,
      gateway,
    });

    expect(result.created).toBe(false);
    expect(result.nodeId).toBe(existing.id);
    expect(result.via).toBe('t9');
    const merged = useCognitionStore.getState().nodes[existing.id]!;
    expect(merged.aliases).toContain(ALIAS_LABEL);
    expect(merged.parentIds).toContain(parent.id);
    expect(nodes()).toHaveLength(2);
  });

  it('T9 certain=false（拿不准）：新建独立节点，绝不合并', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'llm' }, { certain: false });

    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });

    expect(result.created).toBe(true);
    expect(nodes()).toHaveLength(2);
    // 拿不准也要落一条判决缓存，60s 内同一 label 不重复问
    expect(readAliasVerdict(ALIAS_LABEL)).toMatchObject({ target: null, certain: false });
  });

  it('T9 返回的目标键在现有节点里不存在：不造悬空引用，按新建处理', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'ghost-key-not-in-store' });

    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });

    expect(result.created).toBe(true);
    expect(nodes()).toHaveLength(2);
    expect(nodes().every((node) => node.canonicalKey !== 'ghost-key-not-in-store')).toBe(true);
  });

  it('现有节点为空时不调 T9，直接新建', async () => {
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'llm' });
    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });
    expect(result.created).toBe(true);
    expect(gateway.calls).toHaveLength(0);
  });

  it('allowT9=false 时不调 T9（测量/术语路径）', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'llm' });
    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, allowT9: false, gateway });
    expect(result.created).toBe(true);
    expect(result.via).toBe('new');
    expect(gateway.calls).toHaveLength(0);
  });

  it('T9 抛错：不把异常抛给 UI，按新建处理并记「拿不准」', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({}, { failure: new Error('网络断了') });

    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });

    expect(result.created).toBe(true);
    expect(readAliasVerdict(ALIAS_LABEL)).toMatchObject({ target: null, certain: false });
  });

  it('T9 超时（软超时 10ms）：按新建处理，不阻塞用户点击', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'llm' }, { delayMs: 80 });

    const result = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, timeoutMs: 10, gateway });

    expect(result.created).toBe(true);
    expect(readAliasVerdict(ALIAS_LABEL)).toMatchObject({ target: null, certain: false });
  });
});

describe('判决缓存层：0 token 复用与不重问', () => {
  it('T9 判为别名后，同一写法第二次命中确定性层、不再调网关', async () => {
    const existing = seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: existing.canonicalKey });

    const first = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });
    const second = await resolveConceptNodeWithAliases({ label: ALIAS_LABEL, gateway });

    expect(first.via).toBe('t9');
    // 第一次已把写法记进 aliases，第二次确定性层直接命中
    expect(second.via).toBe('alias');
    expect(second.nodeId).toBe(existing.id);
    expect(gateway.calls).toHaveLength(1);
  });

  it('缓存判「确定是新概念」后不再重问 T9（第一次建点后第二次走确定性层）', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({}, { certain: true });

    const first = await resolveConceptIdentity('梯度下降', { gateway });
    expect(first.reused).toBe(false);
    expect(gateway.calls).toHaveLength(1);

    // 同一 label 再来：判决缓存说「确定不是别名」，不重问模型
    const second = await resolveConceptIdentity('梯度下降', { gateway });
    expect(second.via).toBe('verdict-cache');
    expect(gateway.calls).toHaveLength(1);
  });

  it('拿不准的判决在 60s 内不重问，过窗口后允许再问', async () => {
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({}, { certain: false });
    const clock = { now: 1_000_000 };

    await resolveConceptIdentity(ALIAS_LABEL, { gateway, now: () => clock.now });
    expect(gateway.calls).toHaveLength(1);

    clock.now += SAME_LABEL_RETRY_MS - 1;
    const cached = await resolveConceptIdentity(ALIAS_LABEL, { gateway, now: () => clock.now });
    expect(cached.via).toBe('verdict-cache');
    expect(gateway.calls).toHaveLength(1);

    clock.now += 2;
    await resolveConceptIdentity(ALIAS_LABEL, { gateway, now: () => clock.now });
    expect(gateway.calls).toHaveLength(2);
  });

  it('缓存指向的节点已不存在（删库/换工作副本）：作废判定并重新走流程', async () => {
    const existing = seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: existing.canonicalKey });
    await resolveConceptIdentity(ALIAS_LABEL, { gateway });

    // 目标节点没了，但另一个节点还在（否则 T9 层直接跳过）
    useCognitionStore.getState().resetCognition();
    seedNode({ label: '自然语言处理', canonicalKey: 'nlp' });

    const again = await resolveConceptIdentity(ALIAS_LABEL, { gateway });
    expect(again.reused).toBe(false);
    expect(gateway.calls).toHaveLength(2);
    expect(readAliasVerdict(ALIAS_LABEL)).toMatchObject({ target: null, certain: false });
  });

  it('promptVersion 不一致的旧判决视为过期', async () => {
    const data = installMemoryStorage();
    clearAliasVerdicts();
    data.set(
      ALIAS_VERDICT_STORAGE_KEY,
      JSON.stringify({
        [canonicalKeyOf(ALIAS_LABEL)]: { target: 'llm', certain: true, at: Date.now(), promptVersion: 'm6-2' },
      }),
    );
    vi.resetModules();
    const fresh = await import('@/services/identity');
    expect(fresh.readAliasVerdict(ALIAS_LABEL)).toBeNull();
  });

  it('判决缓存写进 localStorage，模块重载后仍生效（持久化）', async () => {
    const data = installMemoryStorage();
    clearAliasVerdicts();
    seedNode({ label: '大语言模型', canonicalKey: 'llm' });
    const gateway = new FakeT9Gateway({ [ALIAS_LABEL]: 'llm' });
    await resolveConceptIdentity(ALIAS_LABEL, { gateway });

    const raw = data.get(ALIAS_VERDICT_STORAGE_KEY);
    expect(raw).toBeDefined();
    expect(raw).toContain(PROMPT_VERSION);

    vi.resetModules();
    const fresh = await import('@/services/identity');
    expect(fresh.readAliasVerdict(ALIAS_LABEL)).toMatchObject({ target: 'llm', certain: true });
  });
});

describe('别名上限与去重（§7 数据模型增量）', () => {
  it('appendAlias 按 normalizeLabel 去重：大小写/空格差异不重复记', () => {
    const base = appendAlias([], 'LLM');
    expect(appendAlias(base, 'llm')).toEqual(['LLM']);
    expect(appendAlias(base, ' LLM ')).toEqual(['LLM']);
    expect(appendAlias(base, '大语言模型')).toEqual(['LLM', '大语言模型']);
    expect(appendAlias(base, '   ')).toEqual(['LLM']);
  });

  it('别名上限 12，超出丢最旧', () => {
    let aliases: string[] = [];
    for (let index = 0; index < 15; index += 1) aliases = appendAlias(aliases, '别名' + index);
    expect(aliases).toHaveLength(MAX_NODE_ALIASES);
    expect(aliases[0]).toBe('别名3');
    expect(aliases[aliases.length - 1]).toBe('别名14');
  });

  it('resolveOrCreateConceptNode 同一 label 不再造第二个节点（同步路径）', () => {
    const first = resolveOrCreateConceptNode({ canonicalKey: 'llm', label: '大语言模型' });
    const second = resolveOrCreateConceptNode({ canonicalKey: 'llm', label: '大语言模型' });
    expect(second).toBe(first);
    expect(nodes()).toHaveLength(1);
  });
});

describe('resolveConceptIdentity 直接调用', () => {
  it('空 label 抛错（不静默返回空节点）', async () => {
    await expect(resolveConceptIdentity('   ')).rejects.toThrow('概念 label 不能为空');
  });

  it('命中既有节点时 reused=true 且 nodeId 有值', async () => {
    const node = seedNode({ label: '梯度下降' });
    const identity = await resolveConceptIdentity('梯度下降');
    expect(identity).toMatchObject({ reused: true, nodeId: node.id, via: 'key' });
  });
});

describe('mock 模式的 T9 同义词（全流程不烧真 token）', () => {
  const existing = [
    { label: '大语言模型', canonicalKey: 'llm', summary: '' },
    { label: '神经网络', canonicalKey: '神经网络', summary: '' },
  ];

  it('中英对应判为别名并给出现有键', () => {
    const out = mockT9({ newLabels: ['large language model', 'neural network'], existingNodes: existing });
    expect(out.aliases).toEqual([
      { newLabel: 'large language model', existingCanonicalKey: 'llm', certain: true },
      { newLabel: 'neural network', existingCanonicalKey: '神经网络', certain: true },
    ]);
  });

  it('无关概念判为新概念（不给 target）', () => {
    const out = mockT9({ newLabels: ['梯度下降'], existingNodes: existing });
    expect(out.aliases[0]?.existingCanonicalKey).toBeNull();
  });

  it('空 existingNodes 时全部判为新概念（不编造目标）', () => {
    const out = mockT9({ newLabels: ['LLM'], existingNodes: [] });
    expect(out.aliases[0]?.existingCanonicalKey).toBeNull();
  });
});
