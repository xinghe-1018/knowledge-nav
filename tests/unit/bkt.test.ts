import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BKT_PARAMS,
  MASTERY_THRESHOLDS,
  deriveMasteryByMode,
  masteryFromBkt,
  updateBkt,
} from '@/services/bkt';
import type { Mastery } from '@/types';

describe('updateBkt', () => {
  it('默认参数符合 §12 M5：pInit 0.2 / pLearn 0.15 / pSlip 0.1 / pGuess 0.25', () => {
    expect(DEFAULT_BKT_PARAMS).toEqual({ pInit: 0.2, pLearn: 0.15, pSlip: 0.1, pGuess: 0.25 });
  });

  it('答对提升掌握概率、答错降低，confidence 与 pKnown 同值', () => {
    const correct = updateBkt(0.2, true);
    const wrong = updateBkt(0.2, false);
    expect(correct.pKnown).toBeGreaterThan(0.2);
    expect(wrong.pKnown).toBeLessThan(0.2);
    expect(correct.confidence).toBe(correct.pKnown);
    expect(wrong.confidence).toBe(wrong.pKnown);
  });

  it('连续答对单调上升、连续答错单调下降（pKnown 数值单调）', () => {
    let pKnown = 0.2;
    const correctSeries: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      pKnown = updateBkt(pKnown, true).pKnown;
      correctSeries.push(pKnown);
    }
    for (let i = 1; i < correctSeries.length; i += 1) {
      expect(correctSeries[i]!).toBeGreaterThan(correctSeries[i - 1]!);
    }
    expect(correctSeries.at(-1)!).toBeLessThanOrEqual(1);

    let wrongKnown = 0.8;
    const wrongSeries: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      wrongKnown = updateBkt(wrongKnown, false).pKnown;
      wrongSeries.push(wrongKnown);
    }
    for (let i = 1; i < wrongSeries.length; i += 1) {
      expect(wrongSeries[i]!).toBeLessThan(wrongSeries[i - 1]!);
    }
    expect(wrongSeries.at(-1)!).toBeGreaterThanOrEqual(0);
  });

  it('对同一观测，先验越高后验越高（单调）', () => {
    const priors = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
    const posteriors = priors.map((prior) => updateBkt(prior, true).pKnown);
    for (let i = 1; i < posteriors.length; i += 1) {
      expect(posteriors[i]!).toBeGreaterThanOrEqual(posteriors[i - 1]!);
    }
  });

  it('边界：输入钳制到 0..1，不会产生 NaN/越界', () => {
    expect(updateBkt(-1, true).pKnown).toBeGreaterThanOrEqual(0);
    expect(updateBkt(2, false).pKnown).toBeLessThanOrEqual(1);
    expect(updateBkt(0, true).pKnown).toBeCloseTo(DEFAULT_BKT_PARAMS.pLearn, 10);
    expect(Number.isNaN(updateBkt(0.5, true).pKnown)).toBe(false);
  });

  it('支持覆盖参数：pSlip=0 且 pGuess=0 时答对后验必为 1', () => {
    // 只有 slip/guess 都为 0 时，答对的似然才把「猜对」完全排除；保留 pGuess=0.25 会得到 0.8 的后验（再 +0.03 学习转移）。
    const result = updateBkt(0.5, true, { pSlip: 0, pGuess: 0 });
    expect(result.pKnown).toBeCloseTo(1, 10);
    const withGuess = updateBkt(0.5, true, { pSlip: 0 });
    expect(withGuess.pKnown).toBeCloseTo(0.83, 10);
  });
});

describe('masteryFromBkt（§9.6 五档阈值）', () => {
  it('阈值边界：0.8→applied、0.6→understood、0.35→blurry、其余 confused', () => {
    expect(MASTERY_THRESHOLDS).toEqual({ applied: 0.8, understood: 0.6, blurry: 0.35 });
    expect(masteryFromBkt(1)).toBe('applied');
    expect(masteryFromBkt(0.8)).toBe('applied');
    expect(masteryFromBkt(0.7999)).toBe('understood');
    expect(masteryFromBkt(0.6)).toBe('understood');
    expect(masteryFromBkt(0.5999)).toBe('blurry');
    expect(masteryFromBkt(0.35)).toBe('blurry');
    expect(masteryFromBkt(0.3499)).toBe('confused');
    expect(masteryFromBkt(0)).toBe('confused');
  });

  it('随 pKnown 单调不降档', () => {
    const order: Mastery[] = ['confused', 'blurry', 'understood', 'applied'];
    let last = -1;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const index = order.indexOf(masteryFromBkt(p));
      expect(index).toBeGreaterThanOrEqual(last);
      last = index;
    }
  });
});

describe('deriveMasteryByMode', () => {
  it('elo 模式直接复用既有 mastery/confidence', () => {
    expect(deriveMasteryByMode('elo', { mastery: 'understood', confidence: 0.72 })).toEqual({
      mastery: 'understood',
      confidence: 0.72,
    });
  });

  it('bkt 模式用 pKnown 换算档位', () => {
    expect(deriveMasteryByMode('bkt', { pKnown: 0.9 })).toEqual({ mastery: 'applied', confidence: 0.9 });
    expect(deriveMasteryByMode('bkt', { pKnown: 0.5 })).toEqual({ mastery: 'blurry', confidence: 0.5 });
    expect(deriveMasteryByMode('bkt', { pKnown: 0.1 })).toEqual({ mastery: 'confused', confidence: 0.1 });
  });

  it('bkt 模式对越界 pKnown 钳制到 0..1', () => {
    expect(deriveMasteryByMode('bkt', { pKnown: 3 })).toEqual({ mastery: 'applied', confidence: 1 });
    expect(deriveMasteryByMode('bkt', { pKnown: -3 })).toEqual({ mastery: 'confused', confidence: 0 });
  });
});
