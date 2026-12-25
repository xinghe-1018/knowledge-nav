import { beforeEach, describe, expect, it } from 'vitest';
import { LlmError } from '@/services/llm';
import type { StreamOptions } from '@/services/llm/gateway';
import type {
  LlmGateway,
  LlmTaskId,
  RunOptions,
  T5Input,
  T5Output,
  TaskContracts,
  TaskResult,
} from '@/services/llm';
import {
  filterCandidateItems,
  generateCandidateBatch,
  labelsOverlap,
  masteredKeySet,
} from '@/services/candidateEngine';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { CandidateDirection, CandidateItem, ConceptNode, Relation } from '@/types';
import {
  createCandidateBatch,
  createCandidateItem,
  createConceptNode,
} from '@/types/factories';

/** T5 脚本：按调用次序返回不同批次（模拟「换汤不换药」与「真换批」两种情况）。 */
type T5Script = (input: T5Input, callIndex: number) => T5Output;

/** 只实现 T5 的假网关：记录每次输入，绝不发网络（单测铁律）。 */
class FakeT5Gateway implements LlmGateway {
  readonly calls: T5Input[] = [];
  readonly signals: Array<AbortSignal | undefined> = [];
  private readonly script: T5Script;

  constructor(script: T5Script) {
    this.script = script;
  }

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (task !== 'T5') throw new Error('测试网关只实现 T5，收到：' + task);
    const t5Input = input as unknown as T5Input;
    this.calls.push(t5Input);
    this.signals.push(_options?.signal);
    const output = this.script(t5Input, this.calls.length - 1);
    return {
      task,
      output: output as unknown as TaskContracts[K]['output'],
      model: 'fake-t5',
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

function candidate(
  label: string,
  direction: CandidateDirection = 'vertical',
  relation: Relation = 'subtopic',
): CandidateItem {
  return createCandidateItem({ label, direction, relation, reason: '测试候选' });
}

/** 造一批恰好 count 张的 T5 输出（validateT5 要求 1 ≤ items.length ≤ count，这里造满 count 张）。 */
function batchOf(labels: readonly string[]): T5Output {
  return { items: labels.map((label) => candidate(label)) };
}

function seedParent(label = '线性代数'): ConceptNode {
  const node = createConceptNode({ label, kind: 'keyword', granularity: 2 });
  useCognitionStore.getState().upsertNode(node);
  return node;
}

function batches() {
  return Object.values(useCognitionStore.getState().batches);
}

describe('candidateEngine 候选过滤（OUTLINE §6.2）', () => {
  it('masteredKeySet 只收 applied 且 confidence>0.8 的节点', () => {
    const applied = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    const edgeConfidence = createConceptNode({ label: '特征向量', kind: 'keyword', granularity: 2 });
    const understood = createConceptNode({ label: '矩阵', kind: 'keyword', granularity: 1 });
    const store = useCognitionStore.getState();
    store.upsertNode(applied);
    store.upsertNode(edgeConfidence);
    store.upsertNode(understood);
    store.appendEvidence(applied.id, {
      source: 'quiz',
      at: 1,
      detail: '连续答对',
      delta: { mastery: 'applied', confidence: 0.9 },
    });
    // 恰好 0.8 不算「已掌握」（§6.2 严格大于）
    store.appendEvidence(edgeConfidence.id, {
      source: 'quiz',
      at: 1,
      detail: '刚好 0.8',
      delta: { mastery: 'applied', confidence: 0.8 },
    });
    store.appendEvidence(understood.id, {
      source: 'quiz',
      at: 1,
      detail: '理解',
      delta: { mastery: 'understood', confidence: 0.95 },
    });
    // 状态指向不存在的节点：跳过，不产生脏键
    store.appendEvidence('node-ghost', {
      source: 'quiz',
      at: 1,
      detail: '孤儿状态',
      delta: { mastery: 'applied', confidence: 0.99 },
    });

    // getState() 返回的是快照：必须在写入之后重新取一次
    const latest = useCognitionStore.getState();
    const result = masteredKeySet(latest.nodes, latest.states);
    expect([...result]).toEqual([applied.canonicalKey]);
  });

  it('filterCandidateItems 剔除已有节点 / 已掌握 / 历史 label，归一化后比较', () => {
    const items = [
      candidate('特征值'),
      candidate(' 特征值 '), // 归一化后与上一条同键 → 也被剔除（历史 label 命中）
      candidate('Frobenius 范数'),
      candidate('对角化'),
      candidate('奇异值'),
    ];
    const kept = filterCandidateItems(items, {
      existingKeys: new Set(['特征值']),
      masteredKeys: new Set(['frobenius范数']),
      historyLabels: new Set(['对角化']),
    });
    expect(kept.map((item) => item.label)).toEqual(['奇异值']);
  });

  it('labelsOverlap 按归一化键计数，重复 label 只算一次', () => {
    expect(labelsOverlap(['甲', '乙', '丙'], ['丙', '乙', '甲'])).toBe(true);
    expect(labelsOverlap(['甲', '乙', '丙'], ['甲', ' 乙 ', '丁'])).toBe(false);
    // 重复项不重复计数：交集实际只有 甲、乙 两个
    expect(labelsOverlap(['甲', '乙'], ['甲', '甲', '乙', '乙', '甲'])).toBe(false);
    expect(labelsOverlap([], ['甲'], 0)).toBe(true);
    expect(labelsOverlap([], ['甲'])).toBe(false);
  });
});

describe('candidateEngine 生成与刷新（OUTLINE §6.2 / H5）', () => {
  beforeEach(() => {
    useCognitionStore.getState().resetCognition();
    useSettingsStore.getState().reset();
  });

  it('父节点不存在时抛中文错误，且不调模型', async () => {
    const gateway = new FakeT5Gateway(() => batchOf(['甲', '乙', '丙', '丁', '戊']));
    await expect(generateCandidateBatch({ parentNodeId: 'node-missing' }, { gateway })).rejects.toThrow(
      /父节点不存在/,
    );
    expect(gateway.calls).toHaveLength(0);
  });

  it('正常生成：count/mix/排除清单按 §6.2 传参，批次落库且 refreshIndex=0', async () => {
    const parent = seedParent();
    const existing = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(existing);

    const gateway = new FakeT5Gateway(() => batchOf(['甲', '乙', '丙', '丁', '戊']));
    const result = await generateCandidateBatch({ parentNodeId: parent.id }, { gateway, now: () => 1234 });

    const sent = gateway.calls[0];
    expect(sent).toBeDefined();
    expect(sent!.count).toBe(5);
    expect(sent!.mix).toEqual({ vertical: 2, horizontal: 2, wildcard: 1 });
    expect(sent!.node).toEqual({
      label: '线性代数',
      canonicalKey: parent.canonicalKey,
      granularity: 2,
    });
    // 排除清单包含现有节点 label（含父节点自身）
    expect(sent!.excludeLabels).toContain('特征值');
    expect(sent!.excludeLabels).toContain('线性代数');
    expect(sent!.masterySummary).toContain('暂无掌握记录');

    expect(result.regenerated).toBe(false);
    expect(result.filteredOut).toBe(0);
    expect(result.batch.refreshIndex).toBe(0);
    expect(result.batch.generatedAt).toBe(1234);
    expect(result.batch.parentNodeId).toBe(parent.id);
    expect(result.batch.items).toHaveLength(5);
    // 落库（addBatch）
    expect(batches()).toHaveLength(1);
    expect(batches()[0]!.id).toBe(result.batch.id);
    expect(batches()[0]!.items).toHaveLength(5);
  });

  it('过滤后恰好 3 张：不重生成，filteredOut 记下被剔除数', async () => {
    const parent = seedParent();
    const existing = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(existing);

    const gateway = new FakeT5Gateway(() => batchOf(['特征值', '线性代数', '甲', '乙', '丙']));
    const result = await generateCandidateBatch({ parentNodeId: parent.id }, { gateway });

    expect(gateway.calls).toHaveLength(1);
    expect(result.regenerated).toBe(false);
    expect(result.filteredOut).toBe(2);
    expect(result.batch.items.map((item) => item.label)).toEqual(['甲', '乙', '丙']);
  });

  it('过滤后 <3 张：把被剔除 label 并入 exclude 重生成一次', async () => {
    const parent = seedParent();
    for (const label of ['特征值', '矩阵']) {
      useCognitionStore.getState().upsertNode(createConceptNode({ label, kind: 'keyword', granularity: 2 }));
    }

    const gateway = new FakeT5Gateway((_input, callIndex) =>
      callIndex === 0
        ? batchOf(['特征值', '线性代数', '矩阵', '甲', '乙']) // 只剩 甲/乙 两张 → <3 触发重生成
        : batchOf(['丁', '戊', '己', '庚', '辛']),
    );
    const result = await generateCandidateBatch({ parentNodeId: parent.id }, { gateway });

    expect(gateway.calls).toHaveLength(2);
    expect(result.regenerated).toBe(true);
    // 第二次请求把「被剔除的 label」并入排除清单（§6.2）
    expect(gateway.calls[1]!.excludeLabels).toContain('特征值');
    expect(gateway.calls[1]!.excludeLabels).toContain('线性代数');
    expect(result.batch.items).toHaveLength(5);
    expect(batches()).toHaveLength(1);
  });

  it('两次都不足 3 张：有几张给几张，不补不编、只调两次', async () => {
    const parent = seedParent();
    const existing = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(existing);

    // 模型两次都硬塞同一个已存在概念 + 一张新的
    const gateway = new FakeT5Gateway(() => batchOf(['特征值', '甲', '特征值', '特征值', '特征值']));
    const result = await generateCandidateBatch({ parentNodeId: parent.id }, { gateway });

    expect(gateway.calls).toHaveLength(2);
    expect(result.regenerated).toBe(true);
    // 归一化判重后只剩 2 个不同候选，其中「特征值」被过滤 → 只剩 1 张
    expect(result.batch.items.map((item) => item.label)).toEqual(['甲']);
  });

  it('刷新：refreshIndex = 上一批 +1；与上一批交集 ≥3 → 换批重生成一次', async () => {
    const parent = seedParent();
    const previous = createCandidateBatch({
      parentNodeId: parent.id,
      items: ['甲', '乙', '丙'].map((label) => candidate(label)),
      refreshIndex: 0,
    });
    useCognitionStore.getState().addBatch(previous);

    const gateway = new FakeT5Gateway((_input, callIndex) =>
      callIndex === 0 ? batchOf(['甲', '乙', '丙', '丁', '戊']) : batchOf(['己', '庚', '辛', '壬', '癸']),
    );
    const result = await generateCandidateBatch({ parentNodeId: parent.id, refresh: true }, { gateway });

    expect(gateway.calls).toHaveLength(2);
    expect(result.regenerated).toBe(true);
    expect(result.batch.refreshIndex).toBe(1);
    // 第二次请求把上一批 label 全量并入排除清单（H5）
    for (const label of ['甲', '乙', '丙']) {
      expect(gateway.calls[1]!.excludeLabels).toContain(label);
    }
    expect(result.batch.items.map((item) => item.label)).toEqual(['己', '庚', '辛', '壬', '癸']);
  });

  it('刷新第二条仍与上批交集 ≥3：接收结果、不再重试（不无限重试）', async () => {
    const parent = seedParent();
    const previous = createCandidateBatch({
      parentNodeId: parent.id,
      items: ['甲', '乙', '丙'].map((label) => candidate(label)),
      refreshIndex: 0,
    });
    useCognitionStore.getState().addBatch(previous);

    // 两次都原样交回上一批（模型无视排除清单）
    const gateway = new FakeT5Gateway(() => batchOf(['甲', '乙', '丙', '丁', '戊']));
    const result = await generateCandidateBatch({ parentNodeId: parent.id, refresh: true }, { gateway });

    expect(gateway.calls).toHaveLength(2);
    expect(result.regenerated).toBe(true);
    expect(result.batch.refreshIndex).toBe(1);
    // 与历史批重复的 label 被本地过滤，只接收真正的新候选
    expect(result.batch.items.map((item) => item.label)).toEqual(['丁', '戊']);
  });

  it('T5 的 LlmError 原样上抛，不吞错也不落库', async () => {
    const parent = seedParent();
    const gateway = new FakeT5Gateway(() => {
      throw new LlmError('timeout', 'T5', 3, 'T5 超时');
    });
    await expect(generateCandidateBatch({ parentNodeId: parent.id }, { gateway })).rejects.toBeInstanceOf(
      LlmError,
    );
    expect(batches()).toHaveLength(0);
  });

  it('已取消时不调用 T5、不落库', async () => {
    const parent = seedParent();
    const gateway = new FakeT5Gateway(() => batchOf(['甲', '乙', '丙', '丁', '戊']));
    const controller = new AbortController();
    controller.abort();
    await expect(
      generateCandidateBatch({ parentNodeId: parent.id, signal: controller.signal }, { gateway }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(gateway.calls).toHaveLength(0);
    expect(batches()).toHaveLength(0);
  });

  it('T5 返回时已取消：signal 已传下去，不再重试也不写批次', async () => {
    const parent = seedParent();
    const controller = new AbortController();
    const gateway = new FakeT5Gateway(() => {
      controller.abort();
      return batchOf(['甲', '乙', '丙', '丁', '戊']);
    });
    await expect(
      generateCandidateBatch({ parentNodeId: parent.id, signal: controller.signal }, { gateway }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(gateway.calls).toHaveLength(1);
    expect(gateway.signals).toEqual([controller.signal]);
    expect(batches()).toHaveLength(0);
  });
});
