import { describe, expect, it } from 'vitest';
import { createConceptNode, createUserNodeState } from '@/types/factories';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { buildKnowledgeTree } from '@/services/knowledgeTree';
import { layoutKnowledgeTree } from '@/services/treeLayout';
import type { ConceptNode, Edge, Mastery, UserNodeState } from '@/types';

/**
 * 500 节点性能压测（OUTLINE §11 非功能 / 验收遗留项）。
 * 用纯计算路径（buildKnowledgeTree + forceFallback 布局）度量规模上限，
 * 不依赖浏览器/ELK worker，可在 vitest 稳定复现。时间阈值取宽松上界，
 * 只用于捕捉数量级回归（实际应为几十毫秒），避免 CI 抖动误报。
 */
function buildForest(count: number): {
  nodes: Record<string, ConceptNode>;
  edges: Edge[];
  states: Record<string, UserNodeState>;
} {
  const nodes: Record<string, ConceptNode> = {};
  const states: Record<string, UserNodeState> = {};
  const edges: Edge[] = [];
  const masteries: Mastery[] = ['unknown', 'blurry', 'understood', 'confused', 'applied'];
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // 分支因子 4 的平衡树：父 = floor((i-1)/4)，根 i=0 无父
    const parentIds = i === 0 ? [] : [ids[Math.floor((i - 1) / 4)]!];
    // 部分节点挂第二个父 → resolveParents 产生 crossLinks（多父冲突）
    if (i > 4 && i % 11 === 0) {
      const second = ids[i - 3]!;
      if (!parentIds.includes(second)) parentIds.push(second);
    }
    const node = createConceptNode({
      label: '概念' + i,
      kind: 'keyword',
      granularity: i % 5,
      canonicalKey: canonicalKeyOf('概念' + i),
      parentIds,
    });
    nodes[node.id] = node;
    ids.push(node.id);
    const state = createUserNodeState(node.id);
    state.mastery = masteries[i % masteries.length]!;
    state.visitCount = i % 3;
    states[node.id] = state;
  }
  // 另加少量 parent 型边（与 parentIds 同向，exercising 边解析路径）
  for (let i = 6; i < count; i += 13) {
    edges.push({ from: ids[Math.floor((i - 1) / 4)]!, to: ids[i]!, type: 'parent' });
  }
  return { nodes, edges, states };
}

describe('500 节点性能压测', () => {
  it('buildKnowledgeTree + fallback 布局在规模下保持正确且耗时可控', async () => {
    const COUNT = 500;
    const { nodes, edges, states } = buildForest(COUNT);

    const t0 = performance.now();
    const tree = buildKnowledgeTree({ nodes, edges, states });
    const layout = await layoutKnowledgeTree(tree, { forceFallback: true });
    const elapsed = performance.now() - t0;

    // 结构正确性
    expect(tree.nodes).toHaveLength(COUNT);
    expect(tree.stats.total).toBe(COUNT);
    expect(tree.roots).toHaveLength(1);
    expect(tree.crossLinks.length).toBeGreaterThan(0);
    expect(layout.engine).toBe('fallback');
    expect(Object.keys(layout.positions)).toHaveLength(COUNT);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
    // 坐标有限（无 NaN/Infinity）
    for (const box of Object.values(layout.positions)) {
      expect(Number.isFinite(box.x)).toBe(true);
      expect(Number.isFinite(box.y)).toBe(true);
    }
    // 宽松时间上界：捕捉数量级回归（O(n^2) 退化），非精确基准
    expect(elapsed).toBeLessThan(2000);
    // 记录实测耗时便于人工观察（不影响断言）
    console.log('[perf] 500 nodes build+layout: ' + elapsed.toFixed(1) + 'ms');
  });

  it('focus 子树裁剪在 500 节点下只保留祖先路径 + 有限层', () => {
    const { nodes, edges, states } = buildForest(500);
    const ids = Object.keys(nodes);
    const deep = ids[ids.length - 1]!;
    const tree = buildKnowledgeTree({ nodes, edges, states, focusNodeId: deep, focusDepth: 1 });
    expect(tree.nodes.length).toBeLessThan(500);
    expect(tree.nodes.some((n) => n.id === deep)).toBe(true);
  });
});
