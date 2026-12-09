import { beforeEach, describe, expect, it } from 'vitest';
import { ancestorPathOf, buildKnowledgeTree, tierOfNode, TIER_ORDER, type KnowledgeTreeNode } from '@/services/knowledgeTree';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { fallbackTreeLayout, layoutKnowledgeTree, measureTreeNode } from '@/services/treeLayout';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { ConceptNode, Edge, UserNodeState } from '@/types';
import { createConceptNode, createUserNodeState } from '@/types/factories';

function node(label: string, parentIds: string[] = [], granularity = 1): ConceptNode {
  return createConceptNode({ label, kind: 'keyword', granularity, parentIds });
}

/** 方向节点（kind=direction）：tier 由 kind+depth 决定，direction 根 = 大方向。 */
function directionNode(label: string, parentIds: string[] = []): ConceptNode {
  return createConceptNode({ label, kind: 'direction', granularity: 0, parentIds });
}
function state(id: string, patch: Partial<UserNodeState>): UserNodeState {
  return { ...createUserNodeState(id), ...patch };
}

function edge(from: string, to: string, type: Edge['type'] = 'parent'): Edge {
  return { from, to, type };
}

/** measureTreeNode 只关心尺寸相关字段，tier/pathLabel 给默认值即可。 */
function treeNode(overrides: Pick<KnowledgeTreeNode, 'id' | 'label' | 'kind' | 'granularity' | 'depth' | 'childCount'> & Partial<KnowledgeTreeNode>): KnowledgeTreeNode {
  return {
    mastery: 'unknown',
    exposure: 'none',
    confidence: 0,
    hasContent: false,
    tier: 'major-concept',
    subjectIds: [],
    pathLabel: '路径 › ' + overrides.label,
    // 难度（m06170）：默认按树深估算，具体取值由用例覆盖
    difficulty: Math.min(5, Math.max(1, overrides.depth + 1)) as KnowledgeTreeNode['difficulty'],
    difficultySource: 'structure',
    ...overrides,
  };
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
});

describe('knowledgeTree 树模型（OUTLINE §9.5 / §6.6）', () => {
  it('parentIds 主父 + 额外路径记成 crossLinks', () => {
    const root = node('数学');
    const a = node('代数', [root.id]);
    const b = node('线性代数', [a.id, root.id]);
    const nodes = { [root.id]: root, [a.id]: a, [b.id]: b };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {} });

    expect(tree.roots).toEqual([root.id]);
    const bNode = tree.nodes.find((item) => item.id === b.id);
    expect(bNode?.parentId).toBe(a.id);
    expect(bNode?.depth).toBe(2);
    expect(tree.crossLinks).toEqual([{ source: root.id, target: b.id, type: 'parent' }]);
    expect(tree.stats.total).toBe(3);
  });

  it('跨层串联：大方向直达深层知识点、大知识点直达更细的点（m03813 网络）', () => {
    const dir = directionNode('计算机');
    const major = node('数据结构', [dir.id]);
    const mid = node('树', [major.id]);
    const leaf = node('平衡树', [mid.id]);
    const nodes = { [dir.id]: dir, [major.id]: major, [mid.id]: mid, [leaf.id]: leaf };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {} });

    // 大方向 → 深层知识点（跳过中间层）；直接子节点不重复连
    expect(tree.tierLinks).toContainEqual({ source: dir.id, target: mid.id, via: 'direction' });
    expect(tree.tierLinks).toContainEqual({ source: dir.id, target: leaf.id, via: 'direction' });
    expect(tree.tierLinks.some((link) => link.source === dir.id && link.target === major.id)).toBe(false);
    // 大知识点 → 更细的知识点（跳过它的直接子节点 mid，连到 leaf）
    expect(tree.tierLinks).toContainEqual({ source: major.id, target: leaf.id, via: 'major-concept' });
    expect(tree.tierLinks.some((link) => link.source === major.id && link.target === mid.id)).toBe(false);
    // 主父边照旧只有相邻两层，跨层边不参与布局
    expect(tree.edges).toHaveLength(3);
    expect(tree.roots).toEqual([dir.id]);
  });
  it('parentIds 缺失时用 type=parent 的边兜底', () => {
    const root = node('数学');
    const child = node('概率论');
    const nodes = { [root.id]: root, [child.id]: child };

    const tree = buildKnowledgeTree({ nodes, edges: { e1: edge(root.id, child.id) }, states: {} });

    expect(tree.nodes.find((item) => item.id === child.id)?.parentId).toBe(root.id);
  });

  it('成环数据被切断，不会死循环', () => {
    const a = node('A', []);
    const b = node('B', [a.id]);
    // A 的父指向 B → A→B→A 环
    const aCyclic: ConceptNode = { ...a, parentIds: [b.id] };
    const nodes = { [a.id]: aCyclic, [b.id]: b };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {} });

    expect(tree.nodes.length).toBe(2);
    expect(tree.roots.length).toBeGreaterThanOrEqual(1);
    // 至少有一条边被剪断：不可能两个节点互为父且都出现在 edges 里
    expect(tree.edges.length).toBeLessThanOrEqual(1);
  });

  it('指向不存在节点的 parentId 被丢弃', () => {
    const orphan = node('孤儿', ['missing-id']);
    const tree = buildKnowledgeTree({ nodes: { [orphan.id]: orphan }, edges: {}, states: {} });
    expect(tree.nodes[0]?.parentId).toBeUndefined();
    expect(tree.roots).toEqual([orphan.id]);
  });

  it('filter=learned 保留学过的节点及其祖先路径', () => {
    const root = node('数学');
    const mid = node('代数', [root.id]);
    const leaf = node('矩阵', [mid.id]);
    const untouched = node('拓扑', [root.id]);
    const nodes = { [root.id]: root, [mid.id]: mid, [leaf.id]: leaf, [untouched.id]: untouched };
    const states = { [leaf.id]: state(leaf.id, { exposure: 'studied', mastery: 'understood' }) };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states, filter: 'learned' });

    const ids = tree.nodes.map((item) => item.id);
    expect(ids).toEqual([root.id, mid.id, leaf.id]);
    expect(ids).not.toContain(untouched.id);
    // stats 按「节点自身的学习状态」统计：祖先只为补全路径留在树里，不算学过
    expect(tree.stats.learned).toBe(1);
    expect(tree.stats.untouched).toBe(2);
  });

  it('filter=weak 只留模糊/困惑节点（+祖先）', () => {
    const root = node('数学');
    const mid = node('代数', [root.id]);
    const weak = node('矩阵', [mid.id]);
    const ok = node('向量', [mid.id]);
    const nodes = { [root.id]: root, [mid.id]: mid, [weak.id]: weak, [ok.id]: ok };
    const states = {
      [weak.id]: state(weak.id, { exposure: 'seen', mastery: 'blurry' }),
      [ok.id]: state(ok.id, { exposure: 'studied', mastery: 'applied', confidence: 0.9 }),
    };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states, filter: 'weak' });

    const ids = tree.nodes.map((item) => item.id);
    expect(ids).toContain(weak.id);
    expect(ids).not.toContain(ok.id);
    expect(tree.stats.weak).toBe(1);
  });

  it('focusNodeId：祖先路径 + 向下 focusDepth 层', () => {
    const root = node('数学');
    const mid = node('代数', [root.id]);
    const focus = node('矩阵', [mid.id]);
    const child = node('特征值', [focus.id]);
    const grandchild = node('特征向量', [child.id]);
    const sibling = node('向量', [mid.id]);
    const nodes = { [root.id]: root, [mid.id]: mid, [focus.id]: focus, [child.id]: child, [grandchild.id]: grandchild, [sibling.id]: sibling };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {}, focusNodeId: focus.id, focusDepth: 1 });

    const ids = tree.nodes.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([root.id, mid.id, focus.id, child.id]));
    expect(ids).not.toContain(grandchild.id);
    expect(ids).not.toContain(sibling.id);
  });

  it('stats：mastered 只算 understood/applied', () => {
    const a = node('A');
    const b = node('B');
    const c = node('C');
    const nodes = { [a.id]: a, [b.id]: b, [c.id]: c };
    const states = {
      [a.id]: state(a.id, { mastery: 'understood', exposure: 'studied' }),
      [b.id]: state(b.id, { mastery: 'applied', exposure: 'studied' }),
      [c.id]: state(c.id, { mastery: 'blurry', exposure: 'seen' }),
    };

    const tree = buildKnowledgeTree({ nodes, edges: {}, states });

    expect(tree.stats.mastered).toBe(2);
    expect(tree.stats.weak).toBe(1);
    expect(tree.stats.untouched).toBe(0);
  });

  it('ancestorPathOf 返回根 → 父（不含自身）', () => {
    const root = node('数学');
    const mid = node('代数', [root.id]);
    const leaf = node('矩阵', [mid.id]);
    const nodes = { [root.id]: root, [mid.id]: mid, [leaf.id]: leaf };

    expect(ancestorPathOf(nodes, {}, leaf.id)).toEqual([root.id, mid.id]);
    expect(ancestorPathOf(nodes, {}, root.id)).toEqual([]);
  });
});

describe('treeLayout 布局（OUTLINE §9.5）', () => {
  it('measureTreeNode 宽度夹在 min/max 之间，中文比英文宽，根节点更高', () => {
    const short = measureTreeNode(treeNode({ id: 'a', label: '矩阵', kind: 'keyword', granularity: 1, depth: 0, childCount: 0 }));
    const long = measureTreeNode(treeNode({ id: 'b', label: '一个非常非常非常非常长的概念标签名字', kind: 'keyword', granularity: 1, depth: 0, childCount: 0 }));
    expect(short.width).toBeGreaterThanOrEqual(148);
    expect(short.width).toBeLessThan(long.width);
    expect(long.width).toBe(320);
    // 根/方向节点（depth 0）比深层节点高：一眼能认出树从哪开始（§12.am）
    expect(short.height).toBe(58);
    const deep = measureTreeNode(treeNode({ id: 'c', label: '矩阵', kind: 'keyword', granularity: 2, depth: 3, childCount: 0 }));
    expect(deep.height).toBe(46);
    // 有后代时多留出「+N」角标的位置，卡片才不会把标签挤到省略号
    const label = '分布式系统一致性';
    const withScope = measureTreeNode(treeNode({ id: 'd', label, kind: 'keyword', granularity: 1, depth: 1, childCount: 3, descendantCount: 3 }));
    const noScope = measureTreeNode(treeNode({ id: 'e', label, kind: 'keyword', granularity: 1, depth: 1, childCount: 0 }));
    expect(withScope.width - noScope.width).toBeGreaterThanOrEqual(26);
  });

  it('层级分类：方向/概念/关键词按 kind + 深度分开（m03329）', () => {
    expect(tierOfNode({ kind: 'direction', depth: 0 })).toBe('major-direction');
    expect(tierOfNode({ kind: 'direction', depth: 2 })).toBe('minor-direction');
    expect(tierOfNode({ kind: 'keyword', depth: 0 })).toBe('major-concept');
    expect(tierOfNode({ kind: 'keyword', depth: 1 })).toBe('major-concept');
    expect(tierOfNode({ kind: 'keyword', depth: 2 })).toBe('minor-concept');
    expect(tierOfNode({ kind: 'keyword', depth: 3 })).toBe('minor-concept');
    expect(tierOfNode({ kind: 'keyword', depth: 4 })).toBe('keyword');
    expect(tierOfNode({ kind: 'term', depth: 1 })).toBe('keyword');
    expect(TIER_ORDER).toEqual(['major-direction', 'minor-direction', 'major-concept', 'minor-concept', 'keyword']);

    // 树模型里要带上 tier 与「根 → 自身」路径，UI 的颜色与悬停提示都靠它
    const dir = createConceptNode({ label: '计算机', kind: 'direction', granularity: 0 });
    const sub = createConceptNode({ label: '人工智能', kind: 'direction', granularity: 1, parentIds: [dir.id] });
    const concept = node('机器学习', [sub.id]);
    const tree = buildKnowledgeTree({ nodes: { [dir.id]: dir, [sub.id]: sub, [concept.id]: concept }, edges: {}, states: {} });
    const byId = Object.fromEntries(tree.nodes.map((n) => [n.id, n]));
    expect(byId[dir.id]!.tier).toBe('major-direction');
    expect(byId[sub.id]!.tier).toBe('minor-direction');
    expect(byId[concept.id]!.tier).toBe('minor-concept');
    expect(byId[dir.id]!.pathLabel).toBe('计算机');
    expect(byId[concept.id]!.pathLabel).toBe('计算机 › 人工智能 › 机器学习');
  });

  it('后代总数：范围大小可算（§12.am）', () => {
    const root = node('数学');
    const a = node('代数', [root.id]);
    const b = node('几何', [root.id]);
    const c = node('矩阵', [a.id]);
    const tree = buildKnowledgeTree({ nodes: { [root.id]: root, [a.id]: a, [b.id]: b, [c.id]: c }, edges: {}, states: {} });
    const scope = Object.fromEntries(tree.nodes.map((n) => [n.id, n.descendantCount]));
    expect(scope[root.id]).toBe(3);
    expect(scope[a.id]).toBe(1);
    expect(scope[b.id]).toBe(0);
    expect(scope[c.id]).toBe(0);
  });

  it('降级布局（横向导图）：父在左、子往右、父垂直居中于子区间', () => {
    const root = node('数学');
    const a = node('代数', [root.id]);
    const b = node('几何', [root.id]);
    const nodes = { [root.id]: root, [a.id]: a, [b.id]: b };
    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {} });

    const layout = fallbackTreeLayout(tree);
    const rootBox = layout.positions[root.id]!;
    const aBox = layout.positions[a.id]!;
    const bBox = layout.positions[b.id]!;

    expect(layout.engine).toBe('fallback');
    // 横向导图（m03463）：同层是上下排，下一层在右侧
    expect(aBox.x).toBeGreaterThan(rootBox.x);
    expect(aBox.x - (rootBox.x + rootBox.width)).toBeGreaterThanOrEqual(108);
    // 兄弟节点垂直不重叠，至少留 56
    expect(bBox.y - (aBox.y + aBox.height)).toBeGreaterThanOrEqual(56);
    // 父节点垂直居中于子区间
    const childrenCenterY = (aBox.y + (bBox.y + bBox.height)) / 2;
    expect(Math.abs(rootBox.y + rootBox.height / 2 - childrenCenterY)).toBeLessThanOrEqual(1);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it('未看的延伸：候选里没点开的概念会作为 pending 挂着（m03556）', () => {
    const root = createConceptNode({ label: '计算机', kind: 'direction', granularity: 0 });
    const clicked = node('操作系统', [root.id]);
    const batches = {
      'batch-1': {
        id: 'batch-1',
        parentNodeId: root.id,
        refreshIndex: 0,
        generatedAt: 100,
        items: [
          { label: '操作系统', canonicalKey: canonicalKeyOf('操作系统'), direction: 'vertical' as const, relation: 'subtopic' as const, reason: '已点开' },
          { label: '计算机网络', canonicalKey: canonicalKeyOf('计算机网络'), direction: 'vertical' as const, relation: 'subtopic' as const, reason: '没看' },
          { label: '数据库', canonicalKey: canonicalKeyOf('数据库'), direction: 'horizontal' as const, relation: 'related' as const, reason: '相邻' },
          { label: '操作系统', canonicalKey: canonicalKeyOf('操作系统'), direction: 'vertical' as const, relation: 'subtopic' as const, reason: '重复' },
        ],
      },
    };
    const tree = buildKnowledgeTree({ nodes: { [root.id]: root, [clicked.id]: clicked }, edges: {}, states: {}, batches });
    expect(tree.stats.pending).toBe(2);
    expect(tree.pending.map((p) => p.label)).toEqual(['计算机网络', '数据库']);
    expect(tree.pending[0]!.parentId).toBe(root.id);
    expect(tree.pending[0]!.batchId).toBe('batch-1');
    expect(tree.pending[0]!.relation).toBe('subtopic');
    // 已落成节点的概念不出现在 pending 里（点了就不算「没看」）
    expect(tree.pending.some((p) => p.canonicalKey === canonicalKeyOf('操作系统'))).toBe(false);
    // 老批次没有 difficulty：按「幽灵点会落在的层级」估算（root 深度 0 → 幽灵点落在第 1 层 → 基础 2）
    expect(tree.pending[0]!.difficulty).toBe(2);
    expect(tree.pending[0]!.difficultySource).toBe('structure');
  });

  it('layoutKnowledgeTree 空树直接返回空布局', async () => {
    const layout = await layoutKnowledgeTree({ nodes: [], edges: [], crossLinks: [], tierLinks: [], roots: [], subjects: [], pending: [], stats: { total: 0, learned: 0, weak: 0, mastered: 0, untouched: 0, pending: 0 } });
    expect(layout.positions).toEqual({});
    expect(layout.engine).toBe('fallback');
  });

  it('layoutKnowledgeTree 默认走 ELK（mrtree），坐标齐全', async () => {
    const root = node('数学');
    const a = node('代数', [root.id]);
    const b = node('矩阵', [a.id]);
    const nodes = { [root.id]: root, [a.id]: a, [b.id]: b };
    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {} });

    const layout = await layoutKnowledgeTree(tree);

    expect(layout.engine).toBe('elk');
    expect(Object.keys(layout.positions)).toHaveLength(3);
    for (const box of Object.values(layout.positions)) {
      expect(Number.isFinite(box.x)).toBe(true);
      expect(Number.isFinite(box.y)).toBe(true);
    }
    // 层深关系：ELK direction RIGHT → 子节点 x 更大（横向导图，m03463）
    expect(layout.positions[a.id]!.x).toBeGreaterThan(layout.positions[root.id]!.x);
    expect(layout.positions[b.id]!.x).toBeGreaterThan(layout.positions[a.id]!.x);
  });
});

describe('难度进树模型（m06170：按难易排序 + 学习时标注）', () => {
  it('模型给了 difficulty 就用它（source=model）；没给按树深估算（source=structure）', () => {
    const dir = directionNode('计算机');
    const model = createConceptNode({ label: '强化学习', kind: 'keyword', granularity: 2, parentIds: [dir.id], difficulty: 5 });
    const plain = createConceptNode({ label: '线性代数', kind: 'keyword', granularity: 2, parentIds: [dir.id] });
    const nodes = { [dir.id]: dir, [model.id]: model, [plain.id]: plain };
    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {}, batches: {} });
    const byId = new Map(tree.nodes.map((n) => [n.id, n]));
    expect(byId.get(dir.id)!.difficulty).toBe(1);
    expect(byId.get(dir.id)!.difficultySource).toBe('structure');
    expect(byId.get(model.id)!.difficulty).toBe(5);
    expect(byId.get(model.id)!.difficultySource).toBe('model');
    // 子节点深度 1 → 结构估算 2
    expect(byId.get(plain.id)!.difficulty).toBe(2);
    expect(byId.get(plain.id)!.difficultySource).toBe('structure');
  });

  it('未看的延伸带上候选自己的难度（幽灵点也有难度刻度）', () => {
    const dir = directionNode('计算机');
    const nodes = { [dir.id]: dir };
    const batches = {
      'batch-1': {
        id: 'batch-1',
        parentNodeId: dir.id,
        refreshIndex: 0,
        generatedAt: 10,
        items: [{ label: '图灵测试', canonicalKey: '图灵测试', direction: 'vertical' as const, relation: 'subtopic' as const, reason: '更细一级的分支', difficulty: 4 as const }],
      },
    };
    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {}, batches });
    expect(tree.pending.length).toBe(1);
    expect(tree.pending[0]!.difficulty).toBe(4);
    expect(tree.pending[0]!.difficultySource).toBe('model');
  });

  it('未看的延伸缺 difficulty 时按来源节点深度估算（m06477：延伸点也要有难度标注）', () => {
    const dir = directionNode('计算机');
    const mid = createConceptNode({ label: '机器学习', kind: 'keyword', granularity: 2, parentIds: [dir.id] });
    const deep = createConceptNode({ label: '强化学习', kind: 'keyword', granularity: 2, parentIds: [mid.id] });
    const nodes = { [dir.id]: dir, [mid.id]: mid, [deep.id]: deep };
    const batches = {
      'batch-1': {
        id: 'batch-1',
        parentNodeId: deep.id,
        refreshIndex: 0,
        generatedAt: 10,
        items: [{ label: '贝尔曼方程', canonicalKey: '贝尔曼方程', direction: 'vertical' as const, relation: 'subtopic' as const, reason: '更细一级的分支' }],
      },
    };
    const tree = buildKnowledgeTree({ nodes, edges: {}, states: {}, batches });
    expect(tree.pending.length).toBe(1);
    // deep 深度 2 → 幽灵点落在第 3 层 = 4 级（深入）
    expect(tree.pending[0]!.difficulty).toBe(4);
    expect(tree.pending[0]!.difficultySource).toBe('structure');
  });
});
