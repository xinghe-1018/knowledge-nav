import { beforeEach, describe, expect, it } from 'vitest';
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
import { openKeyword } from '@/services/keywordNav';
import { clearAliasVerdicts } from '@/services/identity';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { ConceptNode } from '@/types';
import { createConceptNode } from '@/types/factories';

/**
 * M7.1：点正文 [[kw]] 胶囊必须真的建点/复用再进节点页。
 * 改前：MarkdownView 兜底与术语页都只 navigate('/node/' + key)，节点不存在 → 死胡同。
 */

class FakeT9Gateway implements LlmGateway {
  readonly calls: T9Input[] = [];
  private readonly answers: Map<string, string | null>;

  constructor(answers: Record<string, string | null> = {}) {
    this.answers = new Map(Object.entries(answers));
  }

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (task !== 'T9') throw new Error('测试网关只实现 T9，收到：' + task);
    const t9Input = input as unknown as T9Input;
    this.calls.push(t9Input);
    const output: T9Output = {
      aliases: t9Input.newLabels.map((newLabel) => ({
        newLabel,
        existingCanonicalKey: this.answers.get(newLabel) ?? null,
        certain: true,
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

function seedNode(label: string, canonicalKey = canonicalKeyOf(label)): ConceptNode {
  const node = createConceptNode({ label, kind: 'keyword', granularity: 1, canonicalKey });
  useCognitionStore.getState().upsertNode(node);
  return node;
}

function nodes(): ConceptNode[] {
  return Object.values(useCognitionStore.getState().nodes);
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  clearAliasVerdicts();
});

describe('openKeyword（OUTLINE-NEXT §M7.1）', () => {
  it('空谱系里点关键词：建节点 + 压内容站，返回 created=true', async () => {
    const result = await openKeyword({ key: 'gradientdescent', displayText: '梯度下降' });

    expect(result.created).toBe(true);
    expect(result.reusedVia).toBe('new');
    const node = useCognitionStore.getState().nodes[result.nodeId]!;
    expect(node.label).toBe('梯度下降');
    // canonicalKey 由 label 归一而来（marker 键与 label 在真实数据里一致）
    expect(node.canonicalKey).toBe(canonicalKeyOf('梯度下降'));
    expect(node.granularity).toBe(2);
    // 关键：真的压了一次内容站（改前只改 URL，节点不存在）
    const stack = useViewStore.getState().stack;
    expect(stack[stack.length - 1]).toMatchObject({ type: 'node-content', nodeId: result.nodeId });
  });

  it('同键再点一次：复用同一个节点，不造重复', async () => {
    const first = await openKeyword({ key: 'gradientdescent', displayText: '梯度下降' });
    const second = await openKeyword({ key: 'gradientdescent', displayText: '梯度下降' });

    expect(second.nodeId).toBe(first.nodeId);
    expect(second.created).toBe(false);
    expect(second.reusedVia).toBe('key');
    expect(nodes()).toHaveLength(1);
  });

  it('标签写法不同但概念相同（canonicalKey 一致）：复用既有节点', async () => {
    const existing = seedNode('大语言模型', 'llm');
    const result = await openKeyword({ key: 'llm', displayText: '大语言模型' });

    expect(result.created).toBe(false);
    expect(result.nodeId).toBe(existing.id);
    expect(nodes()).toHaveLength(1);
  });

  it('parentNodeId 给定时连 parent 边 + 写 parentIds（谱系可回溯）', async () => {
    const parent = seedNode('机器学习', 'ml');
    const result = await openKeyword({ key: 'gradientdescent', displayText: '梯度下降', parentNodeId: parent.id });

    const node = useCognitionStore.getState().nodes[result.nodeId]!;
    expect(node.parentIds).toContain(parent.id);
    const edges = Object.values(useCognitionStore.getState().edges);
    expect(edges.some((edge) => edge.from === parent.id && edge.to === result.nodeId && edge.type === 'parent')).toBe(true);
  });

  it('不给 parentNodeId 时不挂父（术语页没有来源节点时）', async () => {
    const result = await openKeyword({ key: 'gradientdescent', displayText: '梯度下降' });
    const node = useCognitionStore.getState().nodes[result.nodeId]!;
    expect(node.parentIds).toEqual([]);
    expect(Object.values(useCognitionStore.getState().edges)).toHaveLength(0);
  });

  it('没给 displayText 时用 key 当 label', async () => {
    const result = await openKeyword({ key: 'gradientdescent' });
    expect(useCognitionStore.getState().nodes[result.nodeId]!.label).toBe('gradientdescent');
  });

  it('T9 判为别名（同义写法已有节点）：复用并记别名', async () => {
    const existing = seedNode('大语言模型', 'llm');
    seedNode('自然语言处理', 'nlp');
    const gateway = new FakeT9Gateway({ 大型语言模型: 'llm' });

    const result = await openKeyword({ key: '大型语言模型', displayText: '大型语言模型', gateway });

    expect(result.created).toBe(false);
    expect(result.reusedVia).toBe('t9');
    expect(result.nodeId).toBe(existing.id);
    expect(useCognitionStore.getState().nodes[existing.id]!.aliases).toContain('大型语言模型');
  });

  it('T9 失败/拿不准：仍能打开一个可用节点（不把错误抛给 UI）', async () => {
    seedNode('自然语言处理', 'nlp');
    const gateway = new FakeT9Gateway({});
    const result = await openKeyword({ key: 'LLM', displayText: 'LLM', gateway, timeoutMs: 10 });
    expect(result.created).toBe(true);
    expect(useViewStore.getState().stack.length).toBe(1);
  });

  it('空 key 且空 displayText：抛错（UI 显示提示，不静默建空节点）', async () => {
    await expect(openKeyword({ key: '   ' })).rejects.toThrow('关键词不能为空');
  });

  it('custom granularity 落到新节点上', async () => {
    const result = await openKeyword({ key: 'nlp', displayText: '自然语言处理', granularity: 1 });
    expect(useCognitionStore.getState().nodes[result.nodeId]!.granularity).toBe(1);
  });
});
