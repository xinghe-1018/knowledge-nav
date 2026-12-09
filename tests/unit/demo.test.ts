import { describe, expect, it } from 'vitest';
import { PRESET_DIRECTIONS, DEMO_GRAPH, RELATION_META, EDGE_META } from '@/lib/demo';
import { canonicalKeyOf } from '@/lib/canonicalKey';

describe('前端演示数据与设计映射（OUTLINE §9）', () => {
  it('预设方向恰好 12 个', () => {
    expect(PRESET_DIRECTIONS).toHaveLength(12);
  });

  it('关系/边类型映射覆盖全部枚举', () => {
    expect(Object.keys(RELATION_META).sort()).toEqual(['application', 'confusable', 'prerequisite', 'related', 'subtopic']);
    expect(Object.keys(EDGE_META).sort()).toEqual(['application', 'confusable', 'parent', 'prerequisite', 'related']);
  });

  it('演示图节点 id 即 canonicalKey，边端点都存在', () => {
    const ids = new Set(DEMO_GRAPH.nodes.map((n) => n.id));
    for (const n of DEMO_GRAPH.nodes) expect(canonicalKeyOf(n.label)).toBe(n.id);
    for (const e of DEMO_GRAPH.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });
});
