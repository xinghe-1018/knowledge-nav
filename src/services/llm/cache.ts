import { PROMPT_VERSION } from '@/lib/constants';
import type { LlmTaskId } from './tasks';

/**
 * LLM 输出缓存（OUTLINE §3.2 / §7.1）：键 = 任务（内容类型）+ 内容键 + promptVersion + model。
 * 内容键由网关按任务取：T1=方向 canonicalKey、T6=节点 canonicalKey、T7/T8=termKey。
 * 不把 mastery/userState 放进来 —— 缓存是内容缓存，状态变化用 bypassCache 重生成（M2）。
 * M0 用内存实现；M4 换成 Dexie 持久缓存（接口不变）。
 */
export interface CacheEntry<T = unknown> {
  value: T;
  createdAt: number;
}

export interface LlmCache {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): void;
  clear(): void;
  size(): number;
}

export class MemoryLlmCache implements LlmCache {
  private readonly map = new Map<string, CacheEntry>();

  get<T = unknown>(key: string): T | undefined {
    return this.map.get(key)?.value as T | undefined;
  }

  set<T = unknown>(key: string, value: T): void {
    this.map.set(key, { value, createdAt: Date.now() });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }

  /** 枚举全部条目（2026-12-08：「导出生成内容」要把已生成的结果落盘）。 */
  entries(): { key: string; value: unknown }[] {
    return [...this.map.entries()].map(([key, entry]) => ({ key, value: entry.value }));
  }
}

/** 持久化适配器（由 backend 注入 Dexie 实现；单测/无库环境为 null，退化为纯内存）。 */
export interface CachePersistAdapter {
  put(key: string, value: unknown, createdAt: number): void;
  remove(key: string): void;
  clear(): void;
  loadAll(): Promise<{ key: string; value: unknown }[]>;
}

/**
 * 写穿持久缓存（审计 MAJOR-2）：内存命中保持同步接口不变，set/delete/clear 同时
 * fire-and-forget 写 Dexie；启动时 hydrate() 把库里的条目灌回内存，刷新后免重烧 token。
 */
export class PersistentLlmCache extends MemoryLlmCache {
  private adapter: CachePersistAdapter | null = null;

  useAdapter(adapter: CachePersistAdapter): void {
    this.adapter = adapter;
  }

  set<T = unknown>(key: string, value: T): void {
    super.set(key, value);
    this.adapter?.put(key, value, Date.now());
  }

  delete(key: string): void {
    super.delete(key);
    this.adapter?.remove(key);
  }

  clear(): void {
    super.clear();
    this.adapter?.clear();
  }

  /** 把持久层条目灌回内存（绕过适配器写，避免重复落库）；返回灌入条数。 */
  async hydrate(): Promise<number> {
    if (this.adapter === null) return 0;
    const rows = await this.adapter.loadAll();
    for (const row of rows) super.set(row.key, row.value);
    return rows.length;
  }
}

/** 稳定序列化：对象键排序（mock / 非缓存任务的内容键兜底用）。 */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

/** 缓存键：任务（内容类型）+ 内容键 + promptVersion + model。 */
export function buildCacheKey(task: LlmTaskId, contentKey: string, model: string): string {
  return `${task}|${model}|${PROMPT_VERSION}|${contentKey}`;
}

/** 进程内共享缓存（写穿持久层；适配器由 backend 注入，未注入时退化为纯内存）。 */
export const llmCache = new PersistentLlmCache();
