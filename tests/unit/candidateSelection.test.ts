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
import {
  findCandidateItem,
  normalizeCandidate,
  openCandidatePage,
  resolveCandidateNode,
} from '@/services/candidateSelection';
import { linkChildToParent } from '@/services/hierarchy';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import type { CandidateItem, ConceptNode } from '@/types';
import {
  createCandidateBatch,
  createCandidateItem,
  createConceptNode,
} from '@/types/factories';

/** 只实现 T9 的假网关：按构造时的映射回答别名判定，绝不发网络。 */
class FakeT9Gateway implements LlmGateway {
  readonly calls: T9Input[] = [];
  private readonly answers: Map<string, string | null>;
  private readonly certain: boolean;

  constructor(answers: Record<string, string | null>, certain = true) {
    this.answers = new Map(Object.entries(answers));
    this.certain = certain;
  }

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (task !== 'T9') throw new Error('测试网关只实现 T9，收到：' + task);
    const t9Input = input as unknown as T9Input;
    this.calls.push(t9Input);
    const aliases = t9Input.newLabels.map((newLabel) => ({
      newLabel,
      existingCanonicalKey: this.answers.get(newLabel) ?? null,
      certain: this.certain,
    }));
    const output: T9Output = { aliases };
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

function seedParent(label = '机器学习', granularity = 1): ConceptNode {
  const node = createConceptNode({ label, kind: 'direction', granularity });
  useCognitionStore.getState().upsertNode(node);
  return node;
}

function seedBatch(parentId: string, items: CandidateItem[]) {
  const batch = createCandidateBatch({ parentNodeId: parentId, items });
  useCognitionStore.getState().addBatch(batch);
  return batch;
}

function nodes(): ConceptNode[] {
  return Object.values(useCognitionStore.getState().nodes);
}

function edges() {
  return Object.values(useCognitionStore.getState().edges);
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
});

describe('candidateSelection 候选落点（OUTLINE §6.2 / §6.6）', () => {
  it('新建壳节点：kind=keyword、granularity=父+1、parentIds 指向父节点、按 relation 建边', async () => {
    const parent = seedParent();
    const item = createCandidateItem({ label: '梯度下降', direction: 'vertical', relation: 'subtopic', reason: '子话题' });
    const batch = seedBatch(parent.id, [item]);

    const result = await resolveCandidateNode(batch.id, '梯度下降', { skipAliasCheck: true });

    expect(result.created).toBe(true);
    expect(result.matchedBy).toBe('new');
    const node = useCognitionStore.getState().nodes[result.nodeId];
    expect(node).toBeDefined();
    expect(node?.label).toBe('梯度下降');
    expect(node?.kind).toBe('keyword');
    expect(node?.granularity).toBe(2);
    expect(node?.parentIds).toEqual([parent.id]);
    expect(node?.content).toBeUndefined(); // 懒生成：点开后才由 T6 生成内容
    const edge = edges().find((candidate) => candidate.from === parent.id && candidate.to === result.nodeId);
    expect(edge?.type).toBe('parent');
  });

  it('relation 决定边类型：prerequisite→prerequisite、application→application', async () => {
    const parent = seedParent();
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '线性代数', direction: 'vertical', relation: 'prerequisite', reason: '前置' }),
      createCandidateItem({ label: '推荐系统', direction: 'horizontal', relation: 'application', reason: '应用' }),
    ]);

    const pre = await resolveCandidateNode(batch.id, '线性代数', { skipAliasCheck: true });
    const app = await resolveCandidateNode(batch.id, '推荐系统', { skipAliasCheck: true });

    expect(edges().find((edge) => edge.to === pre.nodeId)?.type).toBe('prerequisite');
    expect(edges().find((edge) => edge.to === app.nodeId)?.type).toBe('application');
    // 横向候选也可以是父节点的子概念：granularity 仍取父 +1
    expect(useCognitionStore.getState().nodes[app.nodeId]?.granularity).toBe(2);
  });

  it('canonicalKey 已存在：复用节点、追加 parentIds、不新建', async () => {
    const parent = seedParent();
    const existing = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 1, parentIds: [] });
    useCognitionStore.getState().upsertNode(existing);
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '梯度下降', direction: 'vertical', relation: 'subtopic', reason: '别名' }),
    ]);
    const before = nodes().length;

    const result = await resolveCandidateNode(batch.id, '梯度下降', { skipAliasCheck: true });

    expect(result.matchedBy).toBe('existing');
    expect(result.created).toBe(false);
    expect(result.nodeId).toBe(existing.id);
    expect(nodes().length).toBe(before);
    expect(useCognitionStore.getState().nodes[existing.id]?.parentIds).toEqual([parent.id]);
  });

  it('T9 判定为别名（certain）：复用目标节点并把 label 记进 aliases', async () => {
    const parent = seedParent();
    const target = createConceptNode({ label: '梯度下降法', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(target);
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '最速下降法', direction: 'vertical', relation: 'subtopic', reason: '同义' }),
    ]);
    const gateway = new FakeT9Gateway({ 最速下降法: target.canonicalKey });

    const result = await resolveCandidateNode(batch.id, '最速下降法', { gateway });

    expect(result.matchedBy).toBe('alias');
    expect(result.nodeId).toBe(target.id);
    const node = useCognitionStore.getState().nodes[target.id];
    expect(node?.aliases).toContain('最速下降法');
    expect(node?.parentIds).toEqual([parent.id]);
    expect(gateway.calls.length).toBe(1);
  });

  it('T9 给出 certain=false 时不合并（保守），独立建节点', async () => {
    const parent = seedParent();
    const target = createConceptNode({ label: '梯度下降法', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(target);
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '最速下降法', direction: 'vertical', relation: 'subtopic', reason: '同义' }),
    ]);

    const result = await resolveCandidateNode(batch.id, '最速下降法', {
      gateway: new FakeT9Gateway({ 最速下降法: target.canonicalKey }, false),
    });

    expect(result.matchedBy).toBe('new');
    expect(result.nodeId).not.toBe(target.id);
  });

  it('skipAliasCheck=true 时完全不调 T9', async () => {
    const parent = seedParent();
    const target = createConceptNode({ label: '梯度下降法', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(target);
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '最速下降法', direction: 'vertical', relation: 'subtopic', reason: '同义' }),
    ]);
    const gateway = new FakeT9Gateway({ 最速下降法: target.canonicalKey });

    const result = await resolveCandidateNode(batch.id, '最速下降法', { gateway, skipAliasCheck: true });

    expect(gateway.calls.length).toBe(0);
    expect(result.matchedBy).toBe('new');
  });

  it('候选自带 nodeId 且节点存在：直接复用（历史批次/导入后）', async () => {
    const parent = seedParent();
    const existing = createConceptNode({ label: '正则化', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(existing);
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '正则化', direction: 'vertical', relation: 'subtopic', reason: '已有', nodeId: existing.id }),
    ]);

    const result = await resolveCandidateNode(batch.id, '正则化', { skipAliasCheck: true });

    expect(result.matchedBy).toBe('candidate');
    expect(result.nodeId).toBe(existing.id);
    expect(result.created).toBe(false);
  });

  it('批次不存在 / 候选不存在 → 中文错误', async () => {
    const parent = seedParent();
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '梯度下降', direction: 'vertical', relation: 'subtopic', reason: '子话题' }),
    ]);

    await expect(resolveCandidateNode('batch-missing', '梯度下降')).rejects.toThrow('批次不存在');
    await expect(resolveCandidateNode(batch.id, '不存在的候选')).rejects.toThrow('候选不存在');
  });

  it('openCandidatePage 压入 node-content 并记录 batchId（回退可恢复批次）', async () => {
    const parent = seedParent();
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: '梯度下降', direction: 'vertical', relation: 'subtopic', reason: '子话题' }),
    ]);

    const result = await openCandidatePage(batch.id, '梯度下降', { skipAliasCheck: true });

    const { stack } = useViewStore.getState();
    expect(stack.length).toBe(1);
    expect(stack[0]?.type).toBe('node-content');
    expect(stack[0]?.nodeId).toBe(result.nodeId);
    expect(stack[0]?.batchId).toBe(batch.id);
    expect(stack[0]?.viewId).toBe(result.viewId);
  });

  it('正文关键词下钻补层级：parentIds + parent 边，且幂等（§12.am）', () => {
    const parent = seedParent('计算机');
    const child = createConceptNode({ label: '数据库', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(child);

    linkChildToParent(parent.id, child.id);
    linkChildToParent(parent.id, child.id);

    const state = useCognitionStore.getState();
    expect(state.nodes[child.id]!.parentIds).toEqual([parent.id]);
    expect(state.edges).toHaveLength(1);
    expect(state.edges[0]!.from).toBe(parent.id);
    expect(state.edges[0]!.to).toBe(child.id);
    expect(state.edges[0]!.type).toBe('parent');

    // 自己连自己不建边（脏数据防御）
    linkChildToParent(child.id, child.id);
    expect(useCognitionStore.getState().edges).toHaveLength(1);
  });

  it('findCandidateItem 支持 label / 归一化 key；normalizeCandidate 归一化 canonicalKey', async () => {
    const parent = seedParent();
    const batch = seedBatch(parent.id, [
      createCandidateItem({ label: 'Gradient Descent', direction: 'vertical', relation: 'subtopic', reason: '英文' }),
    ]);

    expect(findCandidateItem(batch, 'Gradient Descent').label).toBe('Gradient Descent');
    expect(findCandidateItem(batch, 'gradient-descent').label).toBe('Gradient Descent');
    // canonicalKeyOf 去掉空格与连字符分隔：'Gradient Descent' → 'gradientdescent'
    expect(normalizeCandidate(batch.items[0]!).canonicalKey).toBe('gradientdescent');
  });
});

describe('候选难度落到节点上（m06170）', () => {
  it('点带 difficulty 的候选：新节点带上难度；已有节点缺难度时被补上', async () => {
    const parent = seedParent('机器学习');
    const batch = createCandidateBatch({
      parentNodeId: parent.id,
      items: [
        createCandidateItem({ label: '梯度下降', direction: 'vertical', relation: 'subtopic', reason: '更细的方法', difficulty: 4 }),
        createCandidateItem({ label: '损失函数', direction: 'horizontal', relation: 'related', reason: '常一起出现', difficulty: 3 }),
      ],
    });
    useCognitionStore.getState().addBatch(batch);

    const first = await resolveCandidateNode(batch.id, '梯度下降', { skipAliasCheck: true });
    expect(useCognitionStore.getState().nodes[first.nodeId]!.difficulty).toBe(4);

    // 再点一次同概念（命中已有节点）：难度不会被候选值覆盖
    const again = await resolveCandidateNode(batch.id, '梯度下降', { skipAliasCheck: true });
    expect(again.nodeId).toBe(first.nodeId);
    expect(useCognitionStore.getState().nodes[first.nodeId]!.difficulty).toBe(4);

    const second = await resolveCandidateNode(batch.id, '损失函数', { skipAliasCheck: true });
    expect(useCognitionStore.getState().nodes[second.nodeId]!.difficulty).toBe(3);
  });
});
