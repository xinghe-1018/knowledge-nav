import type { LlmTaskId } from './tasks';

export type CostOutcome = 'success' | 'error' | 'aborted';

/** 单次 LLM 调用记账（OUTLINE §7.1：task/tokens/耗时/缓存命中）。 */
export interface CostEntry {
  task: LlmTaskId;
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  cacheHit: boolean;
  mock: boolean;
  at: number;
  /** 旧记录没有该字段，按 success 处理。 */
  outcome?: CostOutcome;
  /** 失败/取消的网关错误码（invalid_output、timeout、aborted…）。 */
  errorCode?: string;
}

export interface CostTotals {
  calls: number;
  cacheHits: number;
  /** 失败的调用（含超时/取消）；仍计入 calls 和已消耗 token。 */
  failedCalls: number;
  promptTokens: number;
  completionTokens: number;
}

const STORAGE_KEY = 'kn.costLedger.v1';
const ENTRY_CAP = 500;
const ZERO: CostTotals = { calls: 0, cacheHits: 0, failedCalls: 0, promptTokens: 0, completionTokens: 0 };

/**
 * 浏览器才持久化（m01858：刷新网页不重置消耗量）。
 * vitest/node 里 process 存在 → 不读不写 localStorage，避免单测之间互相污染。
 */
function storageEnabled(): boolean {
  return typeof localStorage !== 'undefined' && typeof process === 'undefined';
}

interface Persisted {
  totals: CostTotals;
  entries: CostEntry[];
}

function loadPersisted(): Persisted {
  if (!storageEnabled()) return { totals: { ...ZERO }, entries: [] };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { totals: { ...ZERO }, entries: [] };
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return {
      totals: { ...ZERO, ...(parsed.totals ?? {}) },
      entries: Array.isArray(parsed.entries) ? parsed.entries.slice(-ENTRY_CAP) : [],
    };
  } catch {
    return { totals: { ...ZERO }, entries: [] };
  }
}

/**
 * token 记账：累计值跨刷新保留（localStorage 写穿），明细只留最近 500 条供设置页表格。
 * 累计与明细分离：明细截断不影响「固定住」的总消耗。
 */
export class CostLedger {
  private entries: CostEntry[];
  private cumulative: CostTotals;

  constructor() {
    const persisted = loadPersisted();
    this.entries = persisted.entries;
    this.cumulative = persisted.totals;
  }

  record(entry: Omit<CostEntry, 'at'> & { at?: number }): void {
    const full: CostEntry = { ...entry, outcome: entry.outcome ?? 'success', at: entry.at ?? Date.now() };
    this.entries.push(full);
    if (this.entries.length > ENTRY_CAP) this.entries = this.entries.slice(-ENTRY_CAP);
    this.cumulative = {
      calls: this.cumulative.calls + 1,
      cacheHits: this.cumulative.cacheHits + (full.cacheHit ? 1 : 0),
      failedCalls: this.cumulative.failedCalls + (full.outcome === 'success' ? 0 : 1),
      promptTokens: this.cumulative.promptTokens + full.promptTokens,
      completionTokens: this.cumulative.completionTokens + full.completionTokens,
    };
    this.persist();
  }

  list(): readonly CostEntry[] {
    return this.entries;
  }

  totals(): CostTotals {
    return { ...this.cumulative };
  }

  reset(): void {
    this.entries = [];
    this.cumulative = { ...ZERO };
    if (storageEnabled()) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* 隐私模式等写不进去就算了 */
      }
    }
  }

  private persist(): void {
    if (!storageEnabled()) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ totals: this.cumulative, entries: this.entries }));
    } catch {
      /* 配额满/隐私模式：记账仍在内存里，不阻断学习 */
    }
  }
}

export const costLedger = new CostLedger();
