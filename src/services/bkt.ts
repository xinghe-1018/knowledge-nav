/**
 * BKT（Bayesian Knowledge Tracing）掌握度估计（OUTLINE §6.4 / §12 M5，M4 先行落算法）。
 *
 * 默认 confidenceMode='elo'，BKT 只在设置里显式切换时使用（§16.2）。
 * 与 Elo 的分工：Elo 是「题目当对手、在线校准」；BKT 是「掌握/未掌握两状态隐马尔可夫」，
 * 每题按 slip/guess 贝叶斯更新，再叠加一次学习转移。两者都输出 0..1 的掌握概率。
 */
import type { Mastery } from '@/types';

export interface BktParams {
  /** 初始掌握概率（P(L0)）。 */
  pInit: number;
  /** 每次观测后的学习转移概率（P(T)）。 */
  pLearn: number;
  /** 已掌握却答错的概率（P(slip)）。 */
  pSlip: number;
  /** 未掌握却答对的概率（P(guess)）。 */
  pGuess: number;
}

/** §12 M5 默认参数：常见 BKT 教学域经验值。 */
export const DEFAULT_BKT_PARAMS: BktParams = {
  pInit: 0.2,
  pLearn: 0.15,
  pSlip: 0.1,
  pGuess: 0.25,
};

/** 掌握度阈值（§9.6 五档口径，与 masteryFromBkt 一致）。 */
export const MASTERY_THRESHOLDS = {
  applied: 0.8,
  understood: 0.6,
  blurry: 0.35,
} as const;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * 单题 BKT 更新。
 * 1) 用当前掌握概率预测答对概率 P(correct)=P(L)·(1−slip)+(1−P(L))·guess；
 * 2) 按观测做贝叶斯后验；
 * 3) 叠加学习转移 P(L') = P(L|obs) + (1−P(L|obs))·pLearn。
 * confidence 与 pKnown 同值（BKT 下「掌握概率」就是置信度）。
 */
export function updateBkt(
  pKnown: number,
  correct: boolean,
  params: Partial<BktParams> = {},
): { pKnown: number; confidence: number } {
  const merged: BktParams = { ...DEFAULT_BKT_PARAMS, ...params };
  const prior = clamp01(pKnown);
  const pCorrect = prior * (1 - merged.pSlip) + (1 - prior) * merged.pGuess;
  const pWrong = prior * merged.pSlip + (1 - prior) * (1 - merged.pGuess);
  // 分母理论上不会为 0（pSlip/pGuess 在 0..1），保护一下避免 NaN 污染状态。
  const posterior = correct
    ? pCorrect === 0
      ? prior
      : (prior * (1 - merged.pSlip)) / pCorrect
    : pWrong === 0
      ? prior
      : (prior * merged.pSlip) / pWrong;
  const next = clamp01(posterior + (1 - posterior) * merged.pLearn);
  return { pKnown: next, confidence: next };
}

/** 掌握概率 → 五档 mastery（>=0.8 applied、>=0.6 understood、>=0.35 blurry、否则 confused）。 */
export function masteryFromBkt(pKnown: number): Mastery {
  const value = clamp01(pKnown);
  if (value >= MASTERY_THRESHOLDS.applied) return 'applied';
  if (value >= MASTERY_THRESHOLDS.understood) return 'understood';
  if (value >= MASTERY_THRESHOLDS.blurry) return 'blurry';
  return 'confused';
}

/** 设置里的掌握概率算法（§3.2 / §6.4）。 */
export type ConfidenceMode = 'elo' | 'bkt';

export interface EloDerivationInput {
  mastery: Mastery;
  confidence: number;
}

export interface BktDerivationInput {
  pKnown: number;
}

export interface DerivedMastery {
  mastery: Mastery;
  confidence: number;
}

/**
 * 按设置分派掌握度推导：
 * - elo：直接复用 M1 已算好的 mastery/confidence（本层不重算，保证与测量结果同源）；
 * - bkt：用 pKnown 换算档位，confidence 即 pKnown。
 */
export function deriveMasteryByMode(mode: 'elo', current: EloDerivationInput): DerivedMastery;
export function deriveMasteryByMode(mode: 'bkt', current: BktDerivationInput): DerivedMastery;
export function deriveMasteryByMode(
  mode: ConfidenceMode,
  current: EloDerivationInput | BktDerivationInput,
): DerivedMastery {
  if (mode === 'elo') {
    const elo = current as EloDerivationInput;
    return { mastery: elo.mastery, confidence: clamp01(elo.confidence) };
  }
  const bkt = current as BktDerivationInput;
  const pKnown = clamp01(bkt.pKnown);
  return { mastery: masteryFromBkt(pKnown), confidence: pKnown };
}
