import { describe, expect, it } from 'vitest';
import {
  CONCEPT_THETA_BY_CLAIM,
  ELO_INITIAL_THETA,
  ELO_K,
  ELO_K_ITEM,
  ELO_THETA_MAX,
  ELO_THETA_MIN,
  conceptConfidence,
  expectedScore,
  initialConceptTheta,
  levelOfRating,
  pickNearestDifficulty,
  ratingOfLevel,
  scoreOfVerdict,
  suggestedDifficulty,
  updateConceptTheta,
  updateItemRating,
  updateUserTheta,
  userMarkConfidence,
} from '@/services/elo';

describe('Elo 在线校准（OUTLINE §6.1）', () => {
  it('rating 与难度档互为刻度：level2 = −400 = θ 初始值', () => {
    expect(ratingOfLevel(2)).toBe(-400);
    expect(ratingOfLevel(1)).toBe(-800);
    expect(ratingOfLevel(5)).toBe(800);
    expect(levelOfRating(-400)).toBe(2);
    expect(ELO_INITIAL_THETA).toBe(ratingOfLevel(2));
  });

  it('rating → 难度档四舍五入并夹在 1–5', () => {
    expect(levelOfRating(-500)).toBe(2);
    expect(levelOfRating(199)).toBe(3);
    expect(levelOfRating(200)).toBe(4);
    expect(levelOfRating(-9999)).toBe(1);
    expect(levelOfRating(9999)).toBe(5);
  });

  it('期望得分：θ 与题目难度同分时为 0.5，且随 θ 单调递增', () => {
    expect(expectedScore(-400, ratingOfLevel(2))).toBeCloseTo(0.5, 10);
    const low = expectedScore(-400, ratingOfLevel(3));
    const mid = expectedScore(0, ratingOfLevel(3));
    const high = expectedScore(400, ratingOfLevel(3));
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
    expect(low + expectedScore(0, ratingOfLevel(1))).toBeGreaterThan(0);
  });

  it('verdict → score：对 1 / 半对 0.5 / 错 0', () => {
    expect(scoreOfVerdict('correct')).toBe(1);
    expect(scoreOfVerdict('partial')).toBe(0.5);
    expect(scoreOfVerdict('wrong')).toBe(0);
  });

  it('答对升 θ、答错降 θ、半对居中，且步长随 K 线性放大', () => {
    const base = ELO_INITIAL_THETA;
    const item = ratingOfLevel(2);
    const up = updateUserTheta(base, item, 1);
    const down = updateUserTheta(base, item, 0);
    const half = updateUserTheta(base, item, 0.5);
    expect(up).toBeGreaterThan(base);
    expect(down).toBeLessThan(base);
    expect(half).toBeGreaterThan(down);
    expect(half).toBeLessThan(up);
    expect(up - base).toBeCloseTo(ELO_K * 0.5, 10);
    expect(updateUserTheta(base, item, 1, 64) - base).toBeCloseTo((up - base) * 2, 10);
  });

  it('答对难题升得更多，答错易题降得更多（难度敏感）', () => {
    const base = 0;
    const easy = updateUserTheta(base, ratingOfLevel(1), 1) - base;
    const hard = updateUserTheta(base, ratingOfLevel(5), 1) - base;
    expect(hard).toBeGreaterThan(easy);
    const missEasy = base - updateUserTheta(base, ratingOfLevel(1), 0);
    const missHard = base - updateUserTheta(base, ratingOfLevel(5), 0);
    expect(missEasy).toBeGreaterThan(missHard);
  });

  it('θ 被夹在 ±800（极端 K 也不越界）', () => {
    expect(updateUserTheta(ELO_THETA_MAX, ratingOfLevel(1), 1, 10_000)).toBe(ELO_THETA_MAX);
    expect(updateUserTheta(ELO_THETA_MIN, ratingOfLevel(5), 0, 10_000)).toBe(ELO_THETA_MIN);
    // 正常 K 下连续答对单调上升且始终 ≤ 上界
    let theta = ELO_INITIAL_THETA;
    for (let i = 0; i < 50; i += 1) theta = updateUserTheta(theta, ratingOfLevel(1), 1);
    expect(theta).toBeGreaterThan(ELO_INITIAL_THETA);
    expect(theta).toBeLessThanOrEqual(ELO_THETA_MAX);
  });

  it('题目难度校准守恒：答对 → d 降、答错 → d 升，步长按 K_item（§6.1 公式）', () => {
    const item = ratingOfLevel(3);
    const afterCorrect = updateItemRating(item, 0, 1);
    const afterWrong = updateItemRating(item, 0, 0);
    expect(afterCorrect).toBeLessThan(item);
    expect(afterWrong).toBeGreaterThan(item);
    expect(afterCorrect - item).toBeCloseTo(ELO_K_ITEM * (expectedScore(0, item) - 1), 10);
    // 同一用户一题一题校准：答对后这题对同一用户更「容易」
    expect(updateItemRating(item, 0, 0.5)).toBe(item);
  });

  it('概念初始 θ：knows +200 / fuzzy 0 / confused −200 / missing −400 / 无自述 0', () => {
    expect(initialConceptTheta('knows')).toBe(200);
    expect(initialConceptTheta('fuzzy')).toBe(0);
    expect(initialConceptTheta('confused')).toBe(-200);
    expect(initialConceptTheta('missing')).toBe(-400);
    expect(initialConceptTheta()).toBe(0);
    expect(CONCEPT_THETA_BY_CLAIM.missing).toBe(-400);
  });

  it('概念置信度：θ=0 → 0.5，随 θ 单调递增，恒在 0–1 开区间', () => {
    expect(conceptConfidence(0)).toBeCloseTo(0.5, 10);
    expect(conceptConfidence(200)).toBeGreaterThan(0.5);
    expect(conceptConfidence(-200)).toBeLessThan(0.5);
    const series = [-800, -400, -200, 0, 200, 400, 800].map(conceptConfidence);
    for (let i = 1; i < series.length; i += 1) expect(series[i]).toBeGreaterThan(series[i - 1]);
    for (const value of series) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('quiz 证据推动概念置信度：连对升高、连错降低', () => {
    let theta = 0;
    for (let i = 0; i < 4; i += 1) theta = updateConceptTheta(theta, ratingOfLevel(3), 1);
    const afterCorrect = conceptConfidence(theta);
    let bad = 0;
    for (let i = 0; i < 4; i += 1) bad = updateConceptTheta(bad, ratingOfLevel(3), 0);
    expect(afterCorrect).toBeGreaterThan(0.5);
    expect(conceptConfidence(bad)).toBeLessThan(0.5);
  });

  it('user-mark 直接覆盖：understood 0.95 / blurry 0.5 / confused 0.2，unknown 不覆盖', () => {
    expect(userMarkConfidence('understood')).toBe(0.95);
    expect(userMarkConfidence('applied')).toBe(0.95);
    expect(userMarkConfidence('blurry')).toBe(0.5);
    expect(userMarkConfidence('confused')).toBe(0.2);
    expect(userMarkConfidence('unknown')).toBeUndefined();
  });

  it('θ 换算参考档：起始 −400 → d2，夹在 1–5', () => {
    expect(suggestedDifficulty(ELO_INITIAL_THETA)).toBe(2);
    expect(suggestedDifficulty(-9999)).toBe(1);
    expect(suggestedDifficulty(9999)).toBe(5);
  });

  it('候选题池取 |d−θ| 最小档；并列取更难；空池返回 undefined', () => {
    expect(pickNearestDifficulty(-400, [1, 2, 3, 4, 5])).toBe(2);
    expect(pickNearestDifficulty(390, [1, 2, 3, 4, 5])).toBe(4);
    expect(pickNearestDifficulty(-200, [2, 3])).toBe(3); // −200 与 d2(−400)/d3(0) 等距，取更难
    expect(pickNearestDifficulty(0, [])).toBeUndefined();
  });
});
