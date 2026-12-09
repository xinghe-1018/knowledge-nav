import { describe, expect, it } from 'vitest';
import { canonicalKeyOf, fnv1a, isSameCanonicalKey, normalizeLabel } from '@/lib/canonicalKey';

describe('canonicalKey 归一化（OUTLINE §6.6）', () => {
  it('英文小写并去掉空格与标点', () => {
    expect(canonicalKeyOf('Gradient Descent!')).toBe('gradientdescent');
    expect(canonicalKeyOf('  gradient   descent  ')).toBe('gradientdescent');
  });

  it('中文原字保留，空格与标点去掉', () => {
    expect(canonicalKeyOf('梯度 下降')).toBe('梯度下降');
    expect(canonicalKeyOf('梯度下降（优化算法）')).toBe('梯度下降优化算法');
  });

  it('全角转半角（NFKC）', () => {
    expect(normalizeLabel('ＡＢＣ')).toBe('abc');
    expect(canonicalKeyOf('ｇｒａｄｉｅｎｔ')).toBe('gradient');
  });

  it('同一概念的不同写法归一到同一键', () => {
    expect(isSameCanonicalKey('Machine Learning', 'machine-learning')).toBe(true);
    expect(isSameCanonicalKey('梯度下降', '梯度 下降')).toBe(true);
    expect(isSameCanonicalKey('梯度下降', '梯度上升')).toBe(false);
  });

  it('空串/纯符号用稳定哈希兜底，且可复现', () => {
    const empty = canonicalKeyOf('   ');
    expect(empty).toMatch(/^key[0-9a-f]+$/);
    expect(canonicalKeyOf('   ')).toBe(empty);
    expect(canonicalKeyOf('!!!')).toMatch(/^key[0-9a-f]+$/);
  });

  it('fnv1a 对同一字符串稳定、对不同字符串不同', () => {
    expect(fnv1a('abc')).toBe(fnv1a('abc'));
    expect(fnv1a('abc')).not.toBe(fnv1a('abd'));
  });
});
