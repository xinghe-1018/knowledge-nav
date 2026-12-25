/**
 * token 记账与软预算（OUTLINE §7.1 / §11 / §12 M5）。
 *
 * 口径（§2 / §11）：每会话 token **软预算 200K**，超预算只提示、不硬断请求——
 * 所以这里只算「用掉多少 / 还剩多少 / 到没到提示线」，绝不提供「拦截」语义。
 * 记账本体在 llm/cost.ts（CostLedger），本文件只做派生的预算视图与按任务分布，
 * 供设置页成本卡与预算提示复用（顶栏不再显示，m11613）。
 */
import type { Settings } from '@/types';
import { getSettings } from '@/stores/settingsStore';
import { costLedger, type CostEntry, type CostLedger, type CostTotals } from '@/services/llm/cost';
import type { LlmTaskId } from '@/services/llm/tasks';

/** 到预算的 80% 变橙提示（§9.7 成本卡）；100% 为「已超预算」但仍可用。 */
export const TOKEN_BUDGET_WARN_RATIO = 0.8;

export type BudgetLevel = 'ok' | 'warning' | 'over';

export interface BudgetStatus {
  /** 软预算（token）。 */
  budget: number;
  /** 已用 token（prompt + completion）。 */
  used: number;
  remaining: number;
  /** used / budget（预算 0 时按 1 处理，避免 Infinity）。 */
  ratio: number;
  level: BudgetLevel;
  exceeded: boolean;
  calls: number;
  cacheHits: number;
  /** 缓存命中率 0..1（无调用时为 0）。 */
  cacheHitRate: number;
  totals: CostTotals;
}

export interface TaskUsage {
  task: LlmTaskId;
  calls: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** 记账表 + 预算 → 预算视图。budget 缺省取设置里的 tokenBudget。 */
export function computeBudgetStatus(ledger: CostLedger = costLedger, budget: number = getSettings().tokenBudget): BudgetStatus {
  const totals = ledger.totals();
  const used = totals.promptTokens + totals.completionTokens;
  const safeBudget = Number.isFinite(budget) && budget > 0 ? budget : 0;
  const ratio = safeBudget === 0 ? (used > 0 ? 1 : 0) : used / safeBudget;
  const exceeded = safeBudget > 0 && used >= safeBudget;
  const level: BudgetLevel = exceeded || ratio >= 1 ? 'over' : ratio >= TOKEN_BUDGET_WARN_RATIO ? 'warning' : 'ok';
  return {
    budget: safeBudget,
    used,
    remaining: Math.max(0, safeBudget - used),
    ratio,
    level,
    exceeded,
    calls: totals.calls,
    cacheHits: totals.cacheHits,
    // 失败请求也是真实开销（计入 calls/token），但不是「可复用生成」的一次有效调用，
    // 因此缓存命中率只在实际完成的调用里算，避免失败把命中率人为压低。
    cacheHitRate: totals.calls - totals.failedCalls <= 0 ? 0 : totals.cacheHits / (totals.calls - totals.failedCalls),
    totals,
  };
}

/** 按任务分布（设置页成本表，§9.7）：按 token 总量降序、同量按 task 名稳定排序。 */
export function usageByTask(entries: readonly CostEntry[] = costLedger.list()): TaskUsage[] {
  const map = new Map<LlmTaskId, TaskUsage>();
  for (const entry of entries) {
    const current = map.get(entry.task) ?? {
      task: entry.task,
      calls: 0,
      cacheHits: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };
    current.calls += 1;
    current.cacheHits += entry.cacheHit ? 1 : 0;
    current.promptTokens += entry.promptTokens;
    current.completionTokens += entry.completionTokens;
    current.totalTokens += entry.promptTokens + entry.completionTokens;
    map.set(entry.task, current);
  }
  return [...map.values()].sort((a, b) => (b.totalTokens - a.totalTokens) || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0));
}

/** 预算提示文案（不硬断）：ok 返回空串，供 UI 决定是否显示。 */
export function budgetMessage(status: BudgetStatus): string {
  if (status.exceeded) {
    return '本会话已用 ' + status.used + ' tokens，超过软预算 ' + status.budget + '（仍可继续，注意成本）';
  }
  if (status.level === 'warning') {
    return '本会话已用 ' + status.used + ' tokens，接近软预算 ' + status.budget;
  }
  return '';
}

export interface TokenPricing {
  /** 每百万输入 token 价格（币种由调用方决定，本层不假设币种/单价）。 */
  inputPerMTokens: number;
  outputPerMTokens: number;
}

/**
 * 估算成本：**不内置价格表**——模型价格随时调整，硬编码会把「估算」变成错误信息。
 * 调用方（设置页）传入当前价格，或返回 undefined 只展示 token 数。
 */
export function estimateCost(totals: Pick<CostTotals, 'promptTokens' | 'completionTokens'>, pricing: TokenPricing): number {
  const { promptTokens, completionTokens } = totals;
  return (
    (promptTokens / 1_000_000) * pricing.inputPerMTokens + (completionTokens / 1_000_000) * pricing.outputPerMTokens
  );
}

/** 设置快照里的预算（供 UI 不传参）。 */
export function budgetFromSettings(settings: Pick<Settings, 'tokenBudget'> = getSettings()): number {
  return settings.tokenBudget;
}
