import { describe, expect, it } from 'vitest';
import {
  DIFFICULTY_LEVELS,
  DIFFICULTY_META,
  aggregateTermDifficulty,
  clampDifficulty,
  difficultyLabel,
  difficultyOfNodeShallow,
  estimateDifficultyByStructure,
  nodeDepthOf,
  resolveNodeDifficulty,
} from '@/services/difficulty';
import { layoutTreeByDifficulty } from '@/services/treeLayout';
import type { KnowledgeTree, KnowledgeTreeNode } from '@/services/knowledgeTree';
import type { ConceptNode } from '@/types';

function concept(id: string, parentIds: string[] = [], extra: Partial<ConceptNode> = {}): ConceptNode {
  return {
    id,
    canonicalKey: id,
    label: id,
    aliases: [],
    kind: 'keyword',
    granularity: 1,
    parentIds,
    provenance: { model: 'mock', promptVersion: 'test', generatedAt: 1 },
    ...extra,
  };
}

function treeNode(id: string, difficulty: KnowledgeTreeNode['difficulty'], depth = 1): KnowledgeTreeNode {
  return {
    id,
    label: id,
    kind: 'keyword',
    granularity: 1,
    tier: 'minor-concept',
    difficulty,
    difficultySource: 'structure',
    subjectIds: [],
    pathLabel: id,
    mastery: 'unknown',
    exposure: 'none',
    confidence: 0,
    hasContent: false,
    depth,
    childCount: 0,
  };
}

function treeOf(nodes: KnowledgeTreeNode[], parentEdges: Array<[string, string]> = []): KnowledgeTree {
  return {
    nodes,
    edges: parentEdges.map(([source, target]) => ({ id: 'parent:' + source + '-' + target, source, target })),
    crossLinks: [],
    tierLinks: [],
    roots: nodes.filter((node) => !parentEdges.some(([, target]) => target === node.id)).map((node) => node.id),
    subjects: [],
    pending: [],
    stats: { total: nodes.length, learned: 0, weak: 0, mastered: 0, untouched: nodes.length, pending: 0 },
  };
}

describe('难度口径（m06170）', () => {
  it('五级都有中文名、颜色与说明，且难度色互不相同', () => {
    expect(DIFFICULTY_LEVELS).toEqual([1, 2, 3, 4, 5]);
    const colors = new Set<string>();
    for (const level of DIFFICULTY_LEVELS) {
      const meta = DIFFICULTY_META[level];
      expect(meta.level).toBe(level);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.hint.length).toBeGreaterThan(6);
      colors.add(meta.color);
    }
    expect(colors.size).toBe(5);
    expect(difficultyLabel(3)).toBe('进阶');
  });

  it('clampDifficulty 把越界值夹回 1–5 且取整', () => {
    expect(clampDifficulty(-3)).toBe(1);
    expect(clampDifficulty(0.4)).toBe(1);
    expect(clampDifficulty(9)).toBe(5);
    expect(clampDifficulty(3.6)).toBe(4);
    expect(clampDifficulty(Number.NaN)).toBe(2);
  });

  it('没有模型值时按树深估算：大方向 1，每深一层 +1，封顶 5', () => {
    expect(estimateDifficultyByStructure({ kind: 'direction', depth: 0 })).toBe(1);
    expect(estimateDifficultyByStructure({ kind: 'direction', depth: 1 })).toBe(2);
    expect(estimateDifficultyByStructure({ kind: 'keyword', depth: 2 })).toBe(3);
    expect(estimateDifficultyByStructure({ kind: 'keyword', depth: 9 })).toBe(5);
  });

  it('模型给的难度优先，缺失才落回估算（并用 source 如实标出来）', () => {
    const withModel = resolveNodeDifficulty({ kind: 'keyword', difficulty: 4 }, 1);
    expect(withModel).toEqual({ level: 4, source: 'model' });
    const without = resolveNodeDifficulty({ kind: 'keyword' }, 2);
    expect(without).toEqual({ level: 3, source: 'structure' });
  });

  it('越界/脏难度会被夹到 1–5（导入旧数据不再让知识树整页崩）', () => {
    expect(resolveNodeDifficulty({ kind: 'keyword', difficulty: 9 as never }, 0)).toEqual({ level: 5, source: 'model' });
    expect(resolveNodeDifficulty({ kind: 'keyword', difficulty: 0 as never }, 0)).toEqual({ level: 1, source: 'model' });
    expect(resolveNodeDifficulty({ kind: 'keyword', difficulty: 3.6 as never }, 0)).toEqual({ level: 4, source: 'model' });
  });

  it('没有树深时按 granularity 估（术语库/候选卡用）', () => {
    expect(difficultyOfNodeShallow({ granularity: 0 })).toBe(1);
    expect(difficultyOfNodeShallow({ granularity: 3 })).toBe(4);
    expect(difficultyOfNodeShallow({ granularity: 3, difficulty: 2 })).toBe(2);
  });

  it('术语难度取提到它的知识点里最难的一个', () => {
    expect(aggregateTermDifficulty([])).toBe(2);
    expect(aggregateTermDifficulty([1, 3, 2])).toBe(3);
    expect(aggregateTermDifficulty([5, 5])).toBe(5);
  });

  it('nodeDepthOf 沿 parentIds 上溯，成环不死循环', () => {
    const nodes: Record<string, ConceptNode> = {
      a: concept('a'),
      b: concept('b', ['a']),
      c: concept('c', ['b']),
      x: concept('x', ['y']),
      y: concept('y', ['x']),
    };
    expect(nodeDepthOf(nodes, 'a')).toBe(0);
    expect(nodeDepthOf(nodes, 'c')).toBe(2);
    expect(nodeDepthOf(nodes, 'x')).toBeLessThan(32);
  });
});

describe('由易到难布局（m06170）', () => {
  it('按难度分 5 条带：上面一条带的 y 严格小于下面一条带，带内节点同 y', () => {
    const nodes = [
      treeNode('a', 1),
      treeNode('b', 3),
      treeNode('c', 3),
      treeNode('d', 5),
    ];
    const layout = layoutTreeByDifficulty(treeOf(nodes));
    expect(layout.bandCount).toBe(5);
    expect(layout.bands.map((band) => band.level)).toEqual([1, 2, 3, 4, 5]);
    const yOf = (id: string): number => layout.positions[id]!.y;
    expect(yOf('a')).toBeLessThan(yOf('b'));
    expect(yOf('c')).toBeLessThan(yOf('d'));
    expect(yOf('b')).toBe(yOf('c'));
    // 空带也占位：高度至少要铺满 5 条带
    expect(layout.height).toBeGreaterThan(4 * 90);
  });

  it('同一条带里按树的先序排（父在子前），且不重叠', () => {
    const nodes = [treeNode('root', 2, 0), treeNode('kid1', 2, 1), treeNode('kid2', 2, 1)];
    const layout = layoutTreeByDifficulty(treeOf(nodes, [['root', 'kid1'], ['root', 'kid2']]));
    const xs = ['root', 'kid1', 'kid2'].map((id) => layout.positions[id]!.x);
    expect(xs[0]).toBeLessThan(xs[1]!);
    expect(xs[1]).toBeLessThan(xs[2]!);
    for (const a of nodes) {
      for (const b of nodes) {
        if (a.id >= b.id) continue;
        const boxA = layout.positions[a.id]!;
        const boxB = layout.positions[b.id]!;
        const overlap = boxA.x < boxB.x + boxB.width && boxB.x < boxA.x + boxA.width && boxA.y < boxB.y + boxB.height && boxB.y < boxA.y + boxA.height;
        expect(overlap).toBe(false);
      }
    }
  });

  it('确定性：同样输入两次给同样坐标', () => {
    const nodes = [treeNode('a', 1), treeNode('b', 2), treeNode('c', 4)];
    const first = layoutTreeByDifficulty(treeOf(nodes));
    const second = layoutTreeByDifficulty(treeOf(nodes));
    expect(second.positions).toEqual(first.positions);
    expect(second.width).toBe(first.width);
  });

  it('空树给最小画布，不产出 NaN', () => {
    const layout = layoutTreeByDifficulty(treeOf([]));
    expect(layout.positions).toEqual({});
    expect(Number.isFinite(layout.width)).toBe(true);
    expect(layout.bands.length).toBe(5);
  });
});
