import { describe, expect, it } from 'vitest';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { T9Output } from '@/services/llm/contracts';
import type { LlmGateway } from '@/services/llm/gateway';
import {
  MAX_T9_EXISTING_NODES,
  findSimilarNodes,
  mergeParentPaths,
  resolveAliasesWithT9,
} from '@/services/dedupe';
import type { ConceptNode } from '@/types';

interface NodePatch {
  label: string;
  canonicalKey?: string;
  aliases?: string[];
  id?: string;
}

function makeNode(patch: NodePatch): ConceptNode {
  return {
    id: patch.id ?? 'node-' + patch.label,
    canonicalKey: patch.canonicalKey ?? canonicalKeyOf(patch.label),
    label: patch.label,
    aliases: patch.aliases ?? [],
    kind: 'keyword',
    granularity: 2,
    parentIds: [],
    provenance: { model: 'test-model', promptVersion: 'test-p1', generatedAt: 0 },
  };
}

interface T9Call {
  newLabels: string[];
  existingNodes: { label: string; canonicalKey: string; summary?: string }[];
}

/** 最小 T9 假网关：记录每次调用的输入，按 aliases 回调给出输出。 */
function makeT9Gateway(
  respond: (call: T9Call) => T9Output["aliases"],
  calls: T9Call[],
): LlmGateway {
  const run = async (_task: string, input: unknown) => {
    const call = input as T9Call;
    calls.push({ newLabels: [...call.newLabels], existingNodes: [...call.existingNodes] });
    return { output: { aliases: respond(call) } };
  };
  return { run } as unknown as LlmGateway;
}

describe('findSimilarNodes', () => {
  it('编辑距离命中相近 label，同 canonicalKey 距离 0 排最前', () => {
    const nodes = [
      makeNode({ label: '反向传播' }),
      makeNode({ label: '梯度下降' }),
      makeNode({ label: '支持向量机', aliases: ['SVM'] }),
    ];
    const byTypo = findSimilarNodes('梯度下降法', nodes);
    expect(byTypo[0]?.node.label).toBe('梯度下降');
    expect(byTypo[0]?.distance).toBe(1);

    const byKey = findSimilarNodes('梯度下降', nodes);
    expect(byKey[0]?.node.label).toBe('梯度下降');
    expect(byKey[0]?.distance).toBe(0);
  });

  it('别名也参与比较（大小写归一后距离 0）', () => {
    const nodes = [makeNode({ label: '支持向量机', aliases: ['SVM'] })];
    expect(findSimilarNodes('svm', nodes)[0]?.distance).toBe(0);
  });

  it('超过 maxDistance 的不返回，limit 生效', () => {
    const nodes = [makeNode({ label: '完全无关的概念' }), makeNode({ label: '梯度下降' })];
    expect(findSimilarNodes('梯度下降法', nodes)).toHaveLength(1);
    expect(findSimilarNodes('梯度下降法', nodes, { maxDistance: 0 })).toHaveLength(0);
    const many = [
      makeNode({ label: '梯度下减' }),
      makeNode({ label: '梯度下降' }),
      makeNode({ label: '梯度下降法' }),
    ];
    expect(findSimilarNodes('梯度下降x', many, { maxDistance: 2, limit: 1 })).toHaveLength(1);
  });
});

describe('resolveAliasesWithT9', () => {
  it('只合并 certain=true 且键真实存在于现有节点的别名', async () => {
    const calls: T9Call[] = [];
    const nodes = [
      makeNode({ label: '梯度下降', aliases: ['最速下降法'] }),
      makeNode({ label: '反向传播' }),
    ];
    const gateway = makeT9Gateway((call) =>
      call.newLabels.map((newLabel) => {
        if (newLabel === '梯度下降法') return { newLabel, existingCanonicalKey: '梯度下降', certain: true };
        if (newLabel === 'SVM') return { newLabel, existingCanonicalKey: '支持向量机', certain: true };
        if (newLabel === '反向传导') return { newLabel, existingCanonicalKey: '反向传播', certain: false };
        return { newLabel, existingCanonicalKey: null, certain: false };
      }),
      calls,
    );
    const merged = await resolveAliasesWithT9({
      gateway,
      newLabels: ['梯度下降法', 'SVM', '反向传导', '学习率'],
      nodes,
    });
    expect(merged.get('梯度下降法')).toBe('梯度下降');
    // 目标键不在现有节点里（模型编造）不合并。
    expect(merged.has('SVM')).toBe(false);
    // certain=false 不合并（保守原则）。
    expect(merged.has('反向传导')).toBe(false);
    expect(merged.has('学习率')).toBe(false);
    expect(merged.size).toBe(1);
    expect(calls).toHaveLength(1);
    // 别名折进 summary，让模型仍能看到同一概念的其他叫法。
    expect(calls[0]?.existingNodes[0]?.summary).toContain('最速下降法');
  });

  it('按 batchSize 分批调用，每批不超过 50 个 label', async () => {
    const calls: T9Call[] = [];
    const gateway = makeT9Gateway((call) => call.newLabels.map((newLabel) => ({ newLabel, existingCanonicalKey: null, certain: false })), calls);
    const nodes = [makeNode({ label: '梯度下降' })];
    const newLabels = Array.from({ length: 120 }, (_, index) => '概念' + (index + 1));
    const merged = await resolveAliasesWithT9({ gateway, newLabels, nodes });
    expect(merged.size).toBe(0);
    expect(calls.map((call) => call.newLabels.length)).toEqual([50, 50, 20]);
  });

  it('现有节点摘要最多传 200 个', async () => {
    const calls: T9Call[] = [];
    const gateway = makeT9Gateway((call) => call.newLabels.map((newLabel) => ({ newLabel, existingCanonicalKey: null, certain: false })), calls);
    const nodes = Array.from({ length: 250 }, (_, index) => makeNode({ label: '节点' + (index + 1) }));
    await resolveAliasesWithT9({ gateway, newLabels: ['新概念'], nodes });
    expect(calls[0]?.existingNodes).toHaveLength(MAX_T9_EXISTING_NODES);
  });

  it('没有新 label 或没有现有节点时不调用模型，返回空 Map', async () => {
    const calls: T9Call[] = [];
    const gateway = makeT9Gateway(() => [], calls);
    const emptyLabels = await resolveAliasesWithT9({ gateway, newLabels: [], nodes: [makeNode({ label: '梯度下降' })] });
    expect(emptyLabels.size).toBe(0);
    const emptyNodes = await resolveAliasesWithT9({ gateway, newLabels: ['新概念'], nodes: [] });
    expect(emptyNodes.size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('mergeParentPaths', () => {
  it('去重追加，且不改入参', () => {
    const parents = ['p1', 'p2'];
    expect(mergeParentPaths(parents, 'p3')).toEqual(['p1', 'p2', 'p3']);
    expect(mergeParentPaths(parents, 'p1')).toEqual(['p1', 'p2']);
    expect(mergeParentPaths(parents, 'p1')).not.toBe(parents);
    expect(parents).toEqual(['p1', 'p2']);
  });
});
