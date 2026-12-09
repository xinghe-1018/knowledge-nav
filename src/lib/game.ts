/** 游戏化 HUD 的纯函数：学者等级由「已掌握节点数」推导（理解+应用），只读展示，不影响认知状态。 */
export interface ScholarRank {
  level: number;
  title: string;
}

const TIERS: Array<{ min: number; level: number; title: string }> = [
  { min: 0, level: 1, title: '见习' },
  { min: 2, level: 2, title: '学徒' },
  { min: 4, level: 3, title: '学者' },
  { min: 7, level: 4, title: '研究员' },
  { min: 11, level: 5, title: '副教授' },
  { min: 16, level: 6, title: '教授' },
];

export function scholarRank(masteredCount: number): ScholarRank {
  const count = Math.max(0, Math.floor(masteredCount));
  let rank = TIERS[0];
  for (const tier of TIERS) if (count >= tier.min) rank = tier;
  return { level: rank.level, title: rank.title };
}

/** 下一等级进度：供等级徽章弹出卡说明「还差几个概念」。 */
export interface RankProgress {
  current: ScholarRank;
  next?: ScholarRank;
  need: number;
  /** 当前等级内的进度 0..1（已是最高级则为 1）。 */
  ratio: number;
}

export function rankProgress(masteredCount: number): RankProgress {
  const count = Math.max(0, Math.floor(masteredCount));
  const current = scholarRank(count);
  const nextTier = TIERS.find((tier) => tier.min > count);
  if (nextTier === undefined) return { current, need: 0, ratio: 1 };
  const prevMin = TIERS.filter((tier) => tier.min <= count).pop()?.min ?? 0;
  const span = nextTier.min - prevMin;
  return {
    current,
    next: { level: nextTier.level, title: nextTier.title },
    need: nextTier.min - count,
    ratio: span <= 0 ? 1 : (count - prevMin) / span,
  };
}

/** 掌握度 0..1 → XP 百分比（整数，供进度条与 aria 值）。 */
export function xpPercent(confidence: number): number {
  if (!Number.isFinite(confidence)) return 0;
  return Math.round(Math.min(1, Math.max(0, confidence)) * 100);
}
