import { describe, expect, it } from 'vitest';
import {
  DIRECTION_BATCH_COUNT,
  DIRECTION_BATCH_SIZE,
  DIRECTION_POOL,
  DEMO_GRAPH,
  RELATION_META,
  EDGE_META,
  PRESET_DIRECTIONS,
  directionBatch,
} from '@/lib/demo';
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

describe('顶层方向池轮换（M10.4 / OUTLINE-M10 §3.3）', () => {
  it('36 个真实学科、互不重复、批次参数自洽', () => {
    expect(DIRECTION_POOL).toHaveLength(36);
    expect(new Set(DIRECTION_POOL).size).toBe(36);
    expect(DIRECTION_BATCH_SIZE).toBe(12);
    expect(DIRECTION_BATCH_COUNT).toBe(3);
    expect(DIRECTION_BATCH_SIZE * DIRECTION_BATCH_COUNT).toBe(DIRECTION_POOL.length);
  });

  it('第 1 批 === PRESET_DIRECTIONS（施工前那 12 个顺序不变）', () => {
    expect(directionBatch(0)).toEqual(PRESET_DIRECTIONS);
    expect(DIRECTION_POOL.slice(0, 12)).toEqual(PRESET_DIRECTIONS);
  });

  it('三批各 12 个，合起来正好铺满 36 个池子', () => {
    const batches = [0, 1, 2].map((i) => directionBatch(i));
    for (const batch of batches) expect(batch).toHaveLength(12);
    expect(new Set(batches.flat()).size).toBe(36);
  });

  it('三批两两不重复（换一批 = 整批全换，H5 同款在顶层）', () => {
    for (let i = 0; i < DIRECTION_BATCH_COUNT; i += 1) {
      const current = new Set(directionBatch(i));
      for (let j = i + 1; j < DIRECTION_BATCH_COUNT; j += 1) {
        expect(directionBatch(j).filter((d) => current.has(d))).toEqual([]);
      }
    }
  });

  it('轮完回绕：第 4 批回到第 1 批，负 index 也回绕', () => {
    expect(directionBatch(3)).toEqual(directionBatch(0));
    expect(directionBatch(6)).toEqual(directionBatch(0));
    expect(directionBatch(-1)).toEqual(directionBatch(2));
    expect(directionBatch(-3)).toEqual(directionBatch(0));
  });

  it('每批都不含重复项（池子内部无重名）', () => {
    for (let i = 0; i < DIRECTION_BATCH_COUNT; i += 1) {
      const batch = directionBatch(i);
      expect(new Set(batch).size).toBe(batch.length);
    }
  });
});
