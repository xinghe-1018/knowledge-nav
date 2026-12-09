import { describe, expect, it } from 'vitest';
import { rankProgress, scholarRank, xpPercent } from '@/lib/game';

describe('scholarRank', () => {
  it('0 个掌握节点是 Lv.1 见习', () => {
    expect(scholarRank(0)).toEqual({ level: 1, title: '见习' });
  });
  it('按阈值升阶', () => {
    expect(scholarRank(2).level).toBe(2);
    expect(scholarRank(4).title).toBe('学者');
    expect(scholarRank(7).level).toBe(4);
    expect(scholarRank(11).level).toBe(5);
    expect(scholarRank(16).title).toBe('教授');
  });
  it('负数/小数防御', () => {
    expect(scholarRank(-3).level).toBe(1);
    expect(scholarRank(4.9).level).toBe(3);
  });
  it('封顶 Lv.6', () => {
    expect(scholarRank(999).level).toBe(6);
  });
});

describe('xpPercent', () => {
  it('夹到 0..100 且取整', () => {
    expect(xpPercent(0.684)).toBe(68);
    expect(xpPercent(-1)).toBe(0);
    expect(xpPercent(2)).toBe(100);
    expect(xpPercent(Number.NaN)).toBe(0);
  });
});

describe('rankProgress', () => {
  it('0 个概念：Lv.1，距 Lv.2 还差 2 个', () => {
    const p = rankProgress(0);
    expect(p.current.level).toBe(1);
    expect(p.next?.level).toBe(2);
    expect(p.need).toBe(2);
    expect(p.ratio).toBe(0);
  });
  it('1 个概念：等级内进度一半', () => {
    const p = rankProgress(1);
    expect(p.need).toBe(1);
    expect(p.ratio).toBeCloseTo(0.5);
  });
  it('顶级：没有 next，ratio=1', () => {
    const p = rankProgress(50);
    expect(p.next).toBeUndefined();
    expect(p.ratio).toBe(1);
    expect(p.need).toBe(0);
  });
});
