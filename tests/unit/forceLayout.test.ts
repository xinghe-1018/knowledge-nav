import { describe, expect, it } from 'vitest';
import { forceLayoutGraph, type ForceLink, type ForceNode } from '@/services/forceLayout';

function chain(count: number): { nodes: ForceNode[]; links: ForceLink[] } {
  const nodes: ForceNode[] = Array.from({ length: count }, (_, index) => ({
    id: 'n' + index,
    width: 90 + (index % 3) * 30,
    height: 28,
  }));
  const links: ForceLink[] = nodes.slice(1).map((node, index) => ({
    source: nodes[index]!.id,
    target: node.id,
    length: 130,
    strength: 0.06,
  }));
  // 额外挂一颗「幽灵点」：星形 + 链式混合，最接近真实图谱
  nodes.push({ id: 'pending', width: 120, height: 26 });
  links.push({ source: 'n0', target: 'pending', length: 120, strength: 0.05 });
  return { nodes, links };
}

describe('forceLayoutGraph（关系图谱布局）', () => {
  it('确定性：同一份输入两次布局结果完全一致', () => {
    const { nodes, links } = chain(10);
    const a = forceLayoutGraph(nodes, links);
    const b = forceLayoutGraph(nodes, links);
    expect(a.positions).toEqual(b.positions);
    expect(a.width).toBe(b.width);
    expect(a.height).toBe(b.height);
  });

  it('没有 NaN / 无穷大，且所有节点都落在画布范围内', () => {
    const { nodes, links } = chain(16);
    const result = forceLayoutGraph(nodes, links, { padding: 48 });
    for (const node of nodes) {
      const box = result.positions[node.id];
      expect(box).toBeDefined();
      expect(Number.isFinite(box!.x)).toBe(true);
      expect(Number.isFinite(box!.y)).toBe(true);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(result.width + 0.01);
      expect(box!.y + box!.height).toBeLessThanOrEqual(result.height + 0.01);
    }
  });

  it('任意两个节点不重叠（标签不会压在一起）', () => {
    const { nodes, links } = chain(20);
    const result = forceLayoutGraph(nodes, links);
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = result.positions[nodes[i]!.id]!;
        const b = result.positions[nodes[j]!.id]!;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(overlapX <= 0 || overlapY <= 0).toBe(true);
      }
    }
  });

  it('空输入不炸：返回空 positions 与最小画布', () => {
    const result = forceLayoutGraph([], []);
    expect(result.positions).toEqual({});
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
  });
});
