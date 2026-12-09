import { describe, expect, it } from 'vitest';
import { buildSubjectIndex, overlapSubjectsOf } from '@/services/subjects';
import { buildKnowledgeTree } from '@/services/knowledgeTree';
import type { ConceptNode, Edge } from '@/types';
import { createConceptNode } from '@/types/factories';

function directionNode(label: string, parentIds: string[] = []): ConceptNode {
  return createConceptNode({ label, kind: 'direction', granularity: 0, parentIds });
}
function concept(label: string, parentIds: string[] = []): ConceptNode {
  return createConceptNode({ label, kind: 'keyword', granularity: 1, parentIds });
}
function edge(from: string, to: string, type: Edge['type'] = 'parent'): Edge {
  return { from, to, type };
}

describe('学科归属（m04332：数学 / 计算机分开成图，重叠点互相提示）', () => {
  it('学科 = 没有父节点的 direction 根；整棵子树归到它下面', () => {
    const math = directionNode('数学');
    const cs = directionNode('计算机');
    const algebra = concept('代数', [math.id]);
    const linear = concept('线性代数', [algebra.id]);
    const ml = concept('机器学习', [cs.id]);
    const nodes = { [math.id]: math, [cs.id]: cs, [algebra.id]: algebra, [linear.id]: linear, [ml.id]: ml };

    const index = buildSubjectIndex(nodes);
    expect(index.subjects.map((s) => s.label)).toEqual(['数学', '计算机'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
    expect(index.subjectIdsOf.get(linear.id)).toEqual([math.id]);
    expect(index.subjectIdsOf.get(ml.id)).toEqual([cs.id]);
    expect(index.subjectLabelsOf.get(linear.id)).toEqual(['数学']);
    expect(index.subjects.find((s) => s.id === math.id)?.nodeIds.sort()).toEqual([math.id, algebra.id, linear.id].sort());
  });

  it('同一概念挂在两门学科下 = 跨学科重叠，两个学科视图里都出现', () => {
    const math = directionNode('数学');
    const cs = directionNode('计算机');
    const linear = concept('线性代数', [math.id, cs.id]);
    const nodes = { [math.id]: math, [cs.id]: cs, [linear.id]: linear };

    const index = buildSubjectIndex(nodes);
    expect(index.subjectIdsOf.get(linear.id)?.length).toBe(2);
    expect(overlapSubjectsOf(index, linear.id, math.id)).toEqual(['计算机']);
    expect([...overlapSubjectsOf(index, linear.id)].sort()).toEqual(['数学', '计算机'].sort());

    const mathTree = buildKnowledgeTree({ nodes, edges: {}, states: {}, subjectId: math.id });
    expect(mathTree.nodes.map((n) => n.label).sort()).toEqual(['数学', '线性代数'].sort());
    expect(mathTree.subjects.map((s) => s.label).length).toBe(2);
    const csTree = buildKnowledgeTree({ nodes, edges: {}, states: {}, subjectId: cs.id });
    expect(csTree.nodes.map((n) => n.label).sort()).toEqual(['计算机', '线性代数'].sort());
    // 学科视图里节点带上全部所属学科，UI 用它挂「也属…」提示
    expect(csTree.nodes.find((n) => n.id === linear.id)?.subjectIds.length).toBe(2);
  });

  it('父引用来自 parent 边也能算出归属；成环数据不死循环', () => {
    const math = directionNode('数学');
    const algebra = concept('代数');
    const linear = concept('线性代数');
    const nodes = { [math.id]: math, [algebra.id]: algebra, [linear.id]: linear };
    const edges = [edge(math.id, algebra.id), edge(algebra.id, linear.id)];
    const index = buildSubjectIndex(nodes, edges);
    expect(index.subjectLabelsOf.get(linear.id)).toEqual(['数学']);

    // 环：algebra → linear → algebra，同时 linear 也挂在 math 下
    const cyclic = { [math.id]: math, [algebra.id]: { ...algebra, parentIds: [linear.id] }, [linear.id]: { ...linear, parentIds: [algebra.id, math.id] } };
    const index2 = buildSubjectIndex(cyclic);
    expect(index2.subjectLabelsOf.get(cyclic[linear.id]!.id)).toEqual(['数学']);
  });

  it('没有父链、但和学科知识点有其它关系边的节点，也算那门学科（否则单独看学科时会消失）', () => {
    const math = directionNode('数学');
    const algebra = concept('代数', [math.id]);
    const related = concept('矩阵'); // 候选里非 subtopic 落成：只有 related 边、没有 parentIds
    const nodes = { [math.id]: math, [algebra.id]: algebra, [related.id]: related };
    const edges = [edge(algebra.id, related.id, 'related')];
    const index = buildSubjectIndex(nodes, edges);
    expect(index.subjectLabelsOf.get(related.id)).toEqual(['数学']);
    const tree = buildKnowledgeTree({ nodes, edges, states: {}, subjectId: math.id });
    expect(tree.nodes.map((n) => n.label)).toContain('矩阵');
  });

  it('没有学科根的孤点不算任何学科（未归类）', () => {
    const lone = concept('学习率');
    const index = buildSubjectIndex({ [lone.id]: lone });
    expect(index.subjects).toEqual([]);
    expect(index.subjectIdsOf.get(lone.id)).toEqual([]);
    // 全图视图仍然照常出现
    const tree = buildKnowledgeTree({ nodes: { [lone.id]: lone }, edges: {}, states: {} });
    expect(tree.nodes.map((n) => n.label)).toEqual(['学习率']);
    expect(tree.subjects).toEqual([]);
  });
});
