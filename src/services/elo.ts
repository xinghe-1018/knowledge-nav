/**
 * Elo 在线校准（OUTLINE §6.1，M1 落地）。
 *
 * rating 空间：rating = 400 × (level − 3)，level 1–5 → −800 / −400 / 0 / 400 / 800。
 * 每题：期望 E = 1 / (1 + 10^((d_rating − θ_user) / 400))，
 *      score = 1（对）/ 0.5（半对）/ 0（错）；
 *      θ_user += K × (score − E)；d_rating += K_item × (E − score)。
 * 默认 K = 32、K_item = 16（设置可调，见 §3.2）。
 *
 * 概念级：θ_c 由自述初始化（knows +200 / fuzzy 0 / confused −200 / missing −400），
 * 直选无自述 = 0；quiz 对错按同一公式更新；confidence = 1 / (1 + 10^(−θ_c / 400))。
 * user-mark 为最强证据，直接覆盖 confidence（understood 0.95 / blurry 0.5 / confused 0.2，§6.4）。
 *
 * 本文件零依赖、纯函数，单测覆盖方向 / 边界 / K 参数 / 单调性（M1 验收）。
 */
import type { Claim, Mastery, QuizDifficulty, QuizVerdict } from '@/types';

/** 用户能力 θ 的更新速率。 */
export const ELO_K = 32;
/** 题目难度 d 的在线校准速率。 */
export const ELO_K_ITEM = 16;
/** θ_user 初始 −400，对应 d2 起始（§6.1）。 */
export const ELO_INITIAL_THETA = -400;
/** level 1 的 rating 下界。 */
export const ELO_THETA_MIN = -800;
/** level 5 的 rating 上界。 */
export const ELO_THETA_MAX = 800;
/** 概念置信度曲线的评分尺度。 */
export const ELO_SCALE = 400;

/** 自述声明 → 概念初始 θ_c（§6.1「自述初始化」）。 */
export const CONCEPT_THETA_BY_CLAIM: Record<Claim, number> = {
  knows: 200,
  fuzzy: 0,
  confused: -200,
  missing: -400,
};

/** user-mark 直接覆盖的置信度（§6.4「最强证据」）。 */
export const USER_MARK_CONFIDENCE: Partial<Record<Mastery, number>> = {
  applied: 0.95,
  understood: 0.95,
  blurry: 0.5,
  confused: 0.2,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 难度档 → rating。level 2 → −400，与 θ_user 初始值同一刻度。 */
export function ratingOfLevel(level: QuizDifficulty): number {
  return ELO_SCALE * (level - 3);
}

/** rating → 最近的难度档（1–5），用于把 θ 换算成 prompt 参考档与候选题选取。 */
export function levelOfRating(theta: number): QuizDifficulty {
  return clamp(Math.round(theta / ELO_SCALE + 3), 1, 5) as QuizDifficulty;
}

/**
 * 期望得分。θ 越高、题越难，E 越接近 0.5；θ = d_rating 时恰为 0.5。
 * 用 rating 刻度参与指数，避免直接拿 1–5 当 Elo 分。
 */
export function expectedScore(thetaUser: number, itemRating: number): number {
  return 1 / (1 + 10 ** ((itemRating - thetaUser) / ELO_SCALE));
}

/** 对/半对/错 → Elo score。 */
export function scoreOfVerdict(verdict: QuizVerdict): number {
  if (verdict === 'correct') return 1;
  if (verdict === 'partial') return 0.5;
  return 0;
}

/** 更新用户能力 θ（答对升、答错降；半对按 0.5 走半步）。 */
export function updateUserTheta(
  thetaUser: number,
  itemRating: number,
  score: number,
  k: number = ELO_K,
): number {
  const expected = expectedScore(thetaUser, itemRating);
  return clamp(thetaUser + k * (score - expected), ELO_THETA_MIN, ELO_THETA_MAX);
}

/**
 * 更新题目难度 rating。按 §6.1 的守恒式 d += K_item × (E − score)：
 * 用户答对（score=1）→ d 降（这题被判得更容易）；答错 → d 升。与 θ_user 更新方向相反。
 */
export function updateItemRating(
  itemRating: number,
  thetaUser: number,
  score: number,
  kItem: number = ELO_K_ITEM,
): number {
  const expected = expectedScore(thetaUser, itemRating);
  return clamp(itemRating + kItem * (expected - score), ELO_THETA_MIN, ELO_THETA_MAX);
}

/** 自述声明 → 概念初始 θ_c。无自述（直选路径）返回 0。 */
export function initialConceptTheta(claim?: Claim): number {
  return claim === undefined ? 0 : CONCEPT_THETA_BY_CLAIM[claim];
}

/** θ_c → 掌握概率（logistic），恒在 (0,1) 且随 θ_c 单调递增。 */
export function conceptConfidence(thetaConcept: number): number {
  return 1 / (1 + 10 ** (-thetaConcept / ELO_SCALE));
}

/**
 * 更新概念 θ_c：把题目难度 rating 当作对手分，公式与 θ_user 相同。
 * 概念答案的 verdict 与题目 verdict 一致（partial 记半对）。
 */
export function updateConceptTheta(
  thetaConcept: number,
  itemRating: number,
  score: number,
  k: number = ELO_K,
): number {
  const expected = expectedScore(thetaConcept, itemRating);
  return clamp(thetaConcept + k * (score - expected), ELO_THETA_MIN, ELO_THETA_MAX);
}

/** user-mark 覆盖的置信度；未知/未标记返回 undefined（保留 Elo 推断值）。 */
export function userMarkConfidence(mastery: Mastery): number | undefined {
  return USER_MARK_CONFIDENCE[mastery];
}

/** θ_user → 传给 T3 的参考难度档（§6.1「换算参考档」）。 */
export function suggestedDifficulty(thetaUser: number): QuizDifficulty {
  return levelOfRating(thetaUser);
}

/**
 * 候选题池选取：取 |d_rating − θ_user| 最小的一档（近似 IRT 最大信息量，§6.1）。
 * 并列时取更难的档（信息量更大、更接近边界）。空池返回 undefined。
 */
export function pickNearestDifficulty(
  thetaUser: number,
  pool: readonly QuizDifficulty[],
): QuizDifficulty | undefined {
  let best: QuizDifficulty | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const level of pool) {
    const distance = Math.abs(ratingOfLevel(level) - thetaUser);
    if (distance < bestDistance || (distance === bestDistance && level > (best ?? 0))) {
      best = level;
      bestDistance = distance;
    }
  }
  return best;
}
