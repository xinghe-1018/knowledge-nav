import { beforeEach, describe, expect, it } from 'vitest';
import { CostLedger } from '@/services/llm/cost';
import type { LlmTaskId } from '@/services/llm/tasks';
import {
  TOKEN_BUDGET_WARN_RATIO,
  budgetMessage,
  computeBudgetStatus,
  estimateCost,
  usageByTask,
} from '@/services/budget';
import { useSettingsStore } from '@/stores/settingsStore';

function ledgerWith(entries: Array<{ task: LlmTaskId; prompt: number; completion: number; cacheHit?: boolean }>): CostLedger {
  const ledger = new CostLedger();
  entries.forEach((entry, index) => {
    ledger.record({
      task: entry.task,
      model: 'mock',
      promptTokens: entry.prompt,
      completionTokens: entry.completion,
      durationMs: 10,
      cacheHit: entry.cacheHit === true,
      mock: true,
      at: index + 1,
    });
  });
  return ledger;
}

beforeEach(() => {
  useSettingsStore.getState().reset();
});

describe('token 记账与软预算（OUTLINE §7.1 / §11）', () => {
  it('空账本：0 用量、ok、命中率 0（不出现 NaN）', () => {
    const status = computeBudgetStatus(new CostLedger(), 200_000);
    expect(status.used).toBe(0);
    expect(status.remaining).toBe(200_000);
    expect(status.ratio).toBe(0);
    expect(status.level).toBe('ok');
    expect(status.cacheHitRate).toBe(0);
    expect(budgetMessage(status)).toBe('');
  });

  it('used = prompt + completion，80% 起 warning，100% 起 over 且 exceeded', () => {
    const warn = computeBudgetStatus(ledgerWith([{ task: 'T6', prompt: 100, completion: 70 }]), 200);
    expect(warn.used).toBe(170);
    expect(warn.ratio).toBeCloseTo(0.85, 5);
    expect(warn.level).toBe('warning');
    expect(warn.exceeded).toBe(false);
    expect(budgetMessage(warn)).toContain('接近软预算');

    const over = computeBudgetStatus(ledgerWith([{ task: 'T6', prompt: 120, completion: 100 }]), 200);
    expect(over.level).toBe('over');
    expect(over.exceeded).toBe(true);
    expect(over.remaining).toBe(0);
    expect(budgetMessage(over)).toContain('超过软预算');
  });

  it('80% 边界：恰好 0.8 算 warning（>=）', () => {
    const status = computeBudgetStatus(ledgerWith([{ task: 'T5', prompt: 100, completion: 60 }]), 200);
    expect(status.ratio).toBe(TOKEN_BUDGET_WARN_RATIO);
    expect(status.level).toBe('warning');
  });

  it('预算是软约束：超预算也不抛错、不阻断（只返回状态）', () => {
    const status = computeBudgetStatus(ledgerWith([{ task: 'T3', prompt: 10_000, completion: 10_000 }]), 1_000);
    expect(status.exceeded).toBe(true);
    expect(() => budgetMessage(status)).not.toThrow();
  });

  it('budget 非正数按 0 处理：有消耗时 ratio=1、level=over，不产生 Infinity', () => {
    const zero = computeBudgetStatus(ledgerWith([{ task: 'T7', prompt: 5, completion: 5 }]), 0);
    expect(zero.ratio).toBe(1);
    expect(zero.level).toBe('over');
    expect(zero.budget).toBe(0);
  });

  it('缺省预算读设置的 tokenBudget（200K）', () => {
    const status = computeBudgetStatus(ledgerWith([{ task: 'T8', prompt: 100, completion: 100 }]));
    expect(status.budget).toBe(200_000);
    expect(status.level).toBe('ok');
  });

  it('缓存命中率 = cacheHits / 成功完成的调用，失败调用不算命中率分母', () => {
    const status = computeBudgetStatus(
      ledgerWith([
        { task: 'T6', prompt: 10, completion: 10, cacheHit: true },
        { task: 'T6', prompt: 10, completion: 10, cacheHit: true },
        { task: 'T5', prompt: 10, completion: 10 },
      ]),
      200_000,
    );
    expect(status.calls).toBe(3);
    expect(status.cacheHits).toBe(2);
    expect(status.cacheHitRate).toBeCloseTo(2 / 3, 5);

    const ledger = ledgerWith([
      { task: 'T6', prompt: 10, completion: 10, cacheHit: true },
      { task: 'T6', prompt: 10, completion: 10, cacheHit: true },
      { task: 'T5', prompt: 10, completion: 10 },
    ]);
    ledger.record({
      task: 'T5',
      model: 'test-model',
      promptTokens: 30,
      completionTokens: 60,
      durationMs: 10,
      cacheHit: false,
      mock: true,
      outcome: 'error',
      errorCode: 'invalid_output',
    });
    const withFailure = computeBudgetStatus(ledger, 200_000);
    expect(withFailure.calls).toBe(4);
    expect(withFailure.totals.failedCalls).toBe(1);
    expect(withFailure.cacheHitRate).toBeCloseTo(2 / 3, 5);
  });

  it('usageByTask：按 token 总量降序聚合，含缓存命中数', () => {
    const usage = usageByTask(
      ledgerWith([
        { task: 'T5', prompt: 10, completion: 10, cacheHit: true },
        { task: 'T6', prompt: 100, completion: 50 },
        { task: 'T6', prompt: 100, completion: 50, cacheHit: true },
        { task: 'T3', prompt: 20, completion: 20 },
      ]).list(),
    );
    // T6 300 > T3 40 > T5 20
    expect(usage.map((item) => item.task)).toEqual(['T6', 'T3', 'T5']);
    expect(usage[0]).toMatchObject({ task: 'T6', calls: 2, cacheHits: 1, totalTokens: 300 });
    expect(usage[2]).toMatchObject({ task: 'T5', calls: 1, cacheHits: 1, totalTokens: 20 });
  });

  it('estimateCost 不内置价格：按调用方给的每百万 token 单价计算', () => {
    const cost = estimateCost({ promptTokens: 1_000_000, completionTokens: 500_000 }, { inputPerMTokens: 2, outputPerMTokens: 8 });
    expect(cost).toBe(2 + 4);
  });
});
