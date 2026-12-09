import { describe, expect, it } from 'vitest';
import { buildTermIndex } from '@/services/termIndex';
import { createConceptNode, createUserNodeState } from '@/types/factories';
import type { ConceptNode, Edge, UserNodeState } from '@/types';

function directionNode(label: string, parentIds: string[] = []): ConceptNode {
  return createConceptNode({ label, kind: 'direction', granularity: 0, parentIds });
}
function concept(label: string, parentIds: string[] = []): ConceptNode {
  return createConceptNode({ label, kind: 'keyword', granularity: 1, parentIds });
}
function withContent(node: ConceptNode, markdown: string): ConceptNode {
  return {
    ...node,
    content: { markdown, sources: [], confidence: 'medium', cachedAt: 1 },
  };
}
function edge(from: string, to: string, type: Edge['type'] = 'parent'): Edge {
  return { from, to, type };
}
function state(nodeId: string, termOpenedKeys: string[]): UserNodeState {
  return { ...createUserNodeState(nodeId), termOpenedKeys };
}

describe('术语库索引（m05020：术语从知识树移出，按学科分组）', () => {
  it('从正文标记收术语：key/显示名/提及节点都在，跨学科只算一个', () => {
    const cs = directionNode('计算机');
    const ml = withContent(concept('机器学习', [cs.id]), '核心是 [[term:mdp|马尔可夫决策过程]] 与 [[term:transformer|Transformer]]。');
    const dl = withContent(concept('深度学习', [cs.id]), '先看 [[term:transformer|Transformer]]，再看 [[term:mdp|MDP]]。');
    const nodes = { [cs.id]: cs, [ml.id]: ml, [dl.id]: dl };

    const index = buildTermIndex({ nodes, edges: {}, states: {} });
    expect(index.total).toBe(2);
    expect(index.groups.map((g) => g.label)).toEqual(['计算机']);
    const labels = index.groups[0]!.terms.map((t) => t.label).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    expect(labels).toEqual(['马尔可夫决策过程', 'Transformer']);
    const mdp = index.groups[0]!.terms.find((t) => t.key === 'mdp')!;
    expect(mdp.nodeIds.length).toBe(2);
    expect(mdp.opened).toBe(false);
  });

  it('打开过的术语（termOpenedKeys）合并进同一术语并标 opened', () => {
    const cs = directionNode('计算机');
    const node = withContent(concept('机器学习', [cs.id]), '核心是 [[term:mdp|马尔可夫决策过程]]。');
    const nodes = { [cs.id]: cs, [node.id]: node };
    const states = { [node.id]: state(node.id, ['马尔可夫决策过程']) };

    const index = buildTermIndex({ nodes, edges: {}, states });
    expect(index.total).toBe(1);
    const term = index.groups[0]!.terms[0]!;
    expect(term.label).toBe('马尔可夫决策过程');
    expect(term.opened).toBe(true);
  });

  it('只有打开记录、正文没标记的术语也收进来（label = 原文）', () => {
    const lone = concept('学习率');
    const nodes = { [lone.id]: lone };
    const states = { [lone.id]: state(lone.id, ['超参数']) };

    const index = buildTermIndex({ nodes, edges: {}, states });
    expect(index.groups.map((g) => g.label)).toEqual(['未归类']);
    expect(index.groups[0]!.terms.map((t) => t.label)).toEqual(['超参数']);
    expect(index.groups[0]!.terms[0]!.key).toBe('超参数');
  });

  it('术语出现在它提及节点所属的每门学科下（共用术语两边都出现），未归类排最后', () => {
    const math = directionNode('数学');
    const cs = directionNode('计算机');
    const linear = withContent(concept('线性代数', [math.id]), '矩阵（[[term:matrix|矩阵]]）是基础。');
    const ml = withContent(concept('机器学习', [cs.id]), '都靠 [[term:matrix|矩阵]] 运算。');
    const lone = withContent(concept('学习率'), '调 [[term:lr|学习率]]。');
    const nodes = { [math.id]: math, [cs.id]: cs, [linear.id]: linear, [ml.id]: ml, [lone.id]: lone };

    const index = buildTermIndex({ nodes, edges: { [math.id + linear.id]: edge(math.id, linear.id) }, states: {} });
    expect(index.total).toBe(2);
    // 学科组按 label 的 zh-Hans-CN 排序（计算机 < 数学），未归类最后
    expect(index.groups.map((g) => g.label)).toEqual(['计算机', '数学', '未归类']);
    expect(index.groups[0]!.terms.map((t) => t.label)).toEqual(['矩阵']);
    expect(index.groups[1]!.terms.map((t) => t.label)).toEqual(['矩阵']);
  });

  it('标签大小写/空格归一到同一术语（不重复列两条）', () => {
    const cs = directionNode('计算机');
    const a = withContent(concept('机器学习', [cs.id]), '看 [[term:t1|Transformer]]。');
    const b = withContent(concept('深度学习', [cs.id]), '再看 [[term:t2|trans former]]。');
    const nodes = { [cs.id]: cs, [a.id]: a, [b.id]: b };

    const index = buildTermIndex({ nodes, edges: {}, states: {} });
    expect(index.total).toBe(1);
    expect(index.groups[0]!.terms.length).toBe(1);
    expect(index.groups[0]!.terms[0]!.nodeIds.length).toBe(2);
  });

  it('空数据返回空索引', () => {
    expect(buildTermIndex({ nodes: {}, edges: {}, states: {} })).toEqual({ groups: [], total: 0 });
  });
});

describe('术语难度（m06170：术语也要能按难易看）', () => {
  it('难度取「提到它的知识点里最难的一个」，组内按难度由易到难排', () => {
    const cs = directionNode('计算机');
    const easy = withContent({ ...concept('基础概念', [cs.id]), difficulty: 1 }, '提到 [[term:easy|简单词]]。');
    const hard = withContent({ ...concept('进阶概念', [cs.id]), difficulty: 4 }, '也提到 [[term:hard|难词]]。');
    const nodes = { [cs.id]: cs, [easy.id]: easy, [hard.id]: hard };
    const index = buildTermIndex({ nodes, edges: {}, states: {} });
    const terms = index.groups[0]!.terms;
    expect(terms.map((term) => term.label)).toEqual(['简单词', '难词']);
    expect(terms[0]!.difficulty).toBe(1);
    expect(terms[1]!.difficulty).toBe(4);
  });

  it('同一术语被深浅两个节点提到时取最难的；没有难度字段按 granularity 估', () => {
    const cs = directionNode('计算机');
    const shallow = withContent(concept('机器学习', [cs.id]), '见 [[term:matrix|矩阵]]。');
    const deep = withContent(createConceptNode({ label: '深度学习', kind: 'keyword', granularity: 3, parentIds: [shallow.id] }), '仍是 [[term:matrix|矩阵]]。');
    const nodes = { [cs.id]: cs, [shallow.id]: shallow, [deep.id]: deep };
    const index = buildTermIndex({ nodes, edges: {}, states: {} });
    const matrix = index.groups.flatMap((group) => group.terms).find((term) => term.label === '矩阵')!;
    // granularity 1 → 2；granularity 3 → 4，取最难 = 4
    expect(matrix.difficulty).toBe(4);
  });
});
