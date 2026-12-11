/**
 * 概念同一性判定（OUTLINE-NEXT §M7.3）。
 *
 * 三层、从便宜到贵：
 * 1) 确定性层（0 token）：canonicalKey 精确 → label 归一 → aliases 归一；
 * 2) 判决缓存层（0 token）：T9 上次的判定持久化在 localStorage，
 *    确定是别名就直连目标节点，确定不是就直接新建、不再重问，拿不准则同 label 60s 内不重复问；
 * 3) T9 层（1 次模型调用）：只在有现有节点、且前两层都没结论时才问，软超时 3s，
 *    超时/报错/拿不准一律「新建独立节点」——错并两个概念会污染谱系与证据链，漏并只是多一个节点。
 *
 * 与 measurement.resolveOrCreateConceptNode 的分工：测量流程用同步版（不需要也不该调 T9）；
 * 用户点击「下钻/学这个关键词」这类显式动作走本文件的异步版。
 */
import { canonicalKeyOf, normalizeLabel } from '@/lib/canonicalKey';
import { PROMPT_VERSION } from '@/lib/constants';
import { useCognitionStore } from '@/stores/cognitionStore';
import { getSettings } from '@/stores/settingsStore';
import { createConceptNode } from '@/types/factories';
import type { ConceptNode } from '@/types';
import { mergeParentPaths, queryAliasVerdicts, type AliasVerdict } from './dedupe';
import { llmGateway, type LlmGateway } from './llm';

/** 这次命中/新建靠的是哪一层（测试与调试用，UI 不需要展示）。 */
export type IdentityVia = 'key' | 'label' | 'alias' | 'verdict-cache' | 't9' | 'new';

export interface IdentityResult {
  canonicalKey: string;
  /** 复用既有节点时给出 nodeId；新建时没有。 */
  nodeId?: string;
  reused: boolean;
  via: IdentityVia;
}

/** 判决缓存条目（localStorage 持久化，键 = canonicalKeyOf(label)）。 */
export interface AliasVerdictCacheEntry {
  /** 判为别名时是目标节点的 canonicalKey；null = 新概念。 */
  target: string | null;
  /** true = 模型确定（target 非空是别名 / target 为 null 确定不是）；false = 拿不准。 */
  certain: boolean;
  /** 写入时间（ms），拿不准时用来算 60s 重问窗口。 */
  at: number;
  /** 写这条判定的 prompt 版本；不一致即过期（避免旧 prompt 的错判一直生效）。 */
  promptVersion: string;
}

/** 单节点别名上限（OUTLINE §7 数据模型增量）。 */
export const MAX_NODE_ALIASES = 12;
/** 拿不准的同一 label 在这个窗口内不重复问模型（省 token）。 */
export const SAME_LABEL_RETRY_MS = 60_000;
/** T9 软超时：超时按拿不准处理，不阻塞用户点击。 */
export const DEFAULT_T9_TIMEOUT_MS = 3_000;
/** 判决缓存键（localStorage；导出文件不含它，纯本机状态）。 */
export const ALIAS_VERDICT_STORAGE_KEY = 'kn.alias-verdicts.v1';
const VERDICT_MAX_ENTRIES = 500;

interface VerdictStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let verdictCache: Map<string, AliasVerdictCacheEntry> | null = null;

function verdictStorage(): VerdictStorage | null {
  try {
    const candidate = (globalThis as { localStorage?: VerdictStorage }).localStorage;
    return candidate ?? null;
  } catch {
    // 隐私模式 / 沙箱里访问 localStorage 会抛 SecurityError：纯内存也能跑，只是刷新后丢缓存。
    return null;
  }
}

function isVerdictEntry(value: unknown): value is AliasVerdictCacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<AliasVerdictCacheEntry>;
  return (
    (entry.target === null || typeof entry.target === 'string') &&
    typeof entry.certain === 'boolean' &&
    typeof entry.at === 'number' &&
    Number.isFinite(entry.at) &&
    typeof entry.promptVersion === 'string'
  );
}

function getVerdictCache(): Map<string, AliasVerdictCacheEntry> {
  if (verdictCache !== null) return verdictCache;
  const cache = new Map<string, AliasVerdictCacheEntry>();
  const storage = verdictStorage();
  if (storage !== null) {
    try {
      const raw = storage.getItem(ALIAS_VERDICT_STORAGE_KEY);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (key.length > 0 && isVerdictEntry(value)) cache.set(key, value);
          }
        }
      }
    } catch {
      // 坏 JSON / 超配额：弃用已存缓存，内存层照常工作。
    }
  }
  verdictCache = cache;
  return cache;
}

function persistVerdictCache(cache: Map<string, AliasVerdictCacheEntry>): void {
  const storage = verdictStorage();
  if (storage === null) return;
  try {
    storage.setItem(ALIAS_VERDICT_STORAGE_KEY, JSON.stringify(Object.fromEntries(cache)));
  } catch {
    // 配额满等写入失败不影响本次判定，下次读取时按已存内容为准。
  }
}

/** 读某个 label 的判决（过期或不存在返回 null，不调模型）。 */
export function readAliasVerdict(label: string): AliasVerdictCacheEntry | null {
  if (label.trim().length === 0) return null;
  const entry = getVerdictCache().get(canonicalKeyOf(label));
  if (entry === undefined) return null;
  if (entry.promptVersion !== PROMPT_VERSION) return null;
  return entry;
}

function writeAliasVerdict(label: string, verdict: { target: string | null; certain: boolean }, at: number): void {
  const cache = getVerdictCache();
  const key = canonicalKeyOf(label);
  if (!cache.has(key) && cache.size >= VERDICT_MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [entryKey, entry] of cache) {
      if (entry.at < oldestAt) {
        oldestAt = entry.at;
        oldestKey = entryKey;
      }
    }
    if (oldestKey !== null) cache.delete(oldestKey);
  }
  cache.set(key, { target: verdict.target, certain: verdict.certain, at, promptVersion: PROMPT_VERSION });
  persistVerdictCache(cache);
}

function deleteAliasVerdict(label: string): void {
  const cache = getVerdictCache();
  if (cache.delete(canonicalKeyOf(label))) persistVerdictCache(cache);
}

/** 清空判决缓存（测试用；也在「换工作副本」时由调用方使用）。 */
export function clearAliasVerdicts(): void {
  verdictCache = new Map<string, AliasVerdictCacheEntry>();
  const storage = verdictStorage();
  if (storage !== null) {
    try {
      storage.removeItem(ALIAS_VERDICT_STORAGE_KEY);
    } catch {
      // 忽略：内存已清空。
    }
  }
}

function findNodeByCanonicalKey(canonicalKey: string): ConceptNode | null {
  const nodes = useCognitionStore.getState().nodes;
  for (const node of Object.values(nodes)) {
    if (node.canonicalKey === canonicalKey) return node;
  }
  return null;
}

function hit(node: ConceptNode, via: IdentityVia): IdentityResult {
  return { canonicalKey: node.canonicalKey, nodeId: node.id, reused: true, via };
}

/**
 * 确定性层（同步、0 token）：这个 label 是否已经是现有概念？
 * 依次比 canonicalKey → label 归一 → aliases 归一；命中返回既有节点信息，否则 null。
 */
export function findExistingConcept(label: string): IdentityResult | null {
  const trimmed = label.trim();
  if (trimmed.length === 0) return null;
  const key = canonicalKeyOf(trimmed);
  const normalized = normalizeLabel(trimmed);
  const nodes = Object.values(useCognitionStore.getState().nodes);
  if (nodes.length === 0) return null;

  const byKey = nodes.find((node) => node.canonicalKey === key);
  if (byKey !== undefined) return hit(byKey, 'key');
  if (normalized.length === 0) return null;

  const byLabel = nodes.find((node) => normalizeLabel(node.label) === normalized);
  if (byLabel !== undefined) return hit(byLabel, 'label');

  const byAlias = nodes.find((node) => node.aliases.some((alias) => normalizeLabel(alias) === normalized));
  if (byAlias !== undefined) return hit(byAlias, 'alias');
  return null;
}

/**
 * 给「只认键」的既有调用点（termLookup 的 T7/T8 缓存键）用的归一键：
 * 确定性层 + 判决缓存 → 既有节点的 canonicalKey；都没命中返回 null。
 * 刻意不调 T9：术语弹窗必须秒开，不能为了归一挂 3 秒模型调用。
 */
export function canonicalKeyIfExisting(label: string): string | null {
  const existing = findExistingConcept(label);
  if (existing !== null) return existing.canonicalKey;
  const cached = readAliasVerdict(label);
  if (cached === null || cached.target === null) return null;
  const node = findNodeByCanonicalKey(cached.target);
  return node === null ? null : node.canonicalKey;
}

export interface ResolveIdentityOptions {
  /** false = 永不调网关（测量/术语路径用）。默认 true。 */
  allowT9?: boolean;
  /** T9 软超时，默认 3000ms。 */
  timeoutMs?: number;
  /** 测试注入网关；默认全局 llmGateway（mock 模式下走 mockT9）。 */
  gateway?: LlmGateway;
  /** 测试注入当前时间（判决缓存的 60s 窗口）。 */
  now?: () => number;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('T9 别名判定超时')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 三层同一性判定：确定性 → 判决缓存 → T9。
 * 返回 IdentityResult；reused=true 时 nodeId 必有值。永不抛网络错误（T9 失败按拿不准处理）。
 */
export async function resolveConceptIdentity(
  label: string,
  opts: ResolveIdentityOptions = {},
): Promise<IdentityResult> {
  const trimmed = label.trim();
  if (trimmed.length === 0) throw new Error('概念 label 不能为空');
  const key = canonicalKeyOf(trimmed);

  const existing = findExistingConcept(trimmed);
  if (existing !== null) return existing;

  const now = opts.now?.() ?? Date.now();
  const cached = readAliasVerdict(trimmed);
  if (cached !== null) {
    if (cached.certain) {
      if (cached.target !== null) {
        const node = findNodeByCanonicalKey(cached.target);
        if (node !== null) return { canonicalKey: node.canonicalKey, nodeId: node.id, reused: true, via: 'verdict-cache' };
        // 缓存指向的节点已不存在（合并/删库/换工作副本）：作废这条判定，重新走完整流程。
        deleteAliasVerdict(trimmed);
      } else {
        // 上次已确定「是新概念」：不再花 token 重问。
        return { canonicalKey: key, reused: false, via: 'verdict-cache' };
      }
    } else if (now - cached.at < SAME_LABEL_RETRY_MS) {
      // 拿不准且还在 60s 窗口内：先新建，避免同一 label 连续点击反复烧 token。
      return { canonicalKey: key, reused: false, via: 'verdict-cache' };
    }
  }

  if (opts.allowT9 === false) return { canonicalKey: key, reused: false, via: 'new' };
  const nodes = Object.values(useCognitionStore.getState().nodes);
  if (nodes.length === 0) return { canonicalKey: key, reused: false, via: 'new' };

  const timeoutMs = opts.timeoutMs ?? DEFAULT_T9_TIMEOUT_MS;
  let verdict: AliasVerdict | null;
  try {
    const verdicts = await withTimeout(
      queryAliasVerdicts({ gateway: opts.gateway ?? llmGateway, newLabels: [trimmed], nodes }),
      timeoutMs,
    );
    verdict = verdicts[0] ?? null;
  } catch {
    // 超时 / 网络 / 校验失败：一律新建，并记「拿不准」。
    writeAliasVerdict(trimmed, { target: null, certain: false }, now);
    return { canonicalKey: key, reused: false, via: 'new' };
  }

  if (verdict === null) {
    writeAliasVerdict(trimmed, { target: null, certain: false }, now);
    return { canonicalKey: key, reused: false, via: 'new' };
  }

  if (verdict.certain && verdict.target !== null) {
    const node = findNodeByCanonicalKey(verdict.target);
    if (node !== null) {
      writeAliasVerdict(trimmed, { target: node.canonicalKey, certain: true }, now);
      return { canonicalKey: node.canonicalKey, nodeId: node.id, reused: true, via: 't9' };
    }
    // 理论上 queryAliasVerdicts 已过滤掉不存在的键，这里兜底不造悬空引用。
    writeAliasVerdict(trimmed, { target: null, certain: false }, now);
    return { canonicalKey: key, reused: false, via: 'new' };
  }

  // 模型说「确定是别名」但目标键不可用（编造/刚被删）→ 只能记「拿不准」，不能记「确定是新概念」。
  writeAliasVerdict(trimmed, { target: null, certain: verdict.targetRejected ? false : verdict.certain }, now);
  return { canonicalKey: key, reused: false, via: 'new' };
}

/**
 * 追加别名：按 normalizeLabel 去重（大小写/全半角/标点差异不算新别名），
 * 超过上限 12 丢最旧（从头部淘汰）。返回值总是新数组，便于调用方比对。
 */
export function appendAlias(aliases: readonly string[], label: string): string[] {
  const trimmed = label.trim();
  if (trimmed.length === 0) return [...aliases];
  const normalized = normalizeLabel(trimmed);
  const exists = aliases.some((alias) =>
    normalized.length > 0 ? normalizeLabel(alias) === normalized : alias.trim() === trimmed,
  );
  if (exists) return [...aliases];
  const next = [...aliases, trimmed];
  return next.length > MAX_NODE_ALIASES ? next.slice(next.length - MAX_NODE_ALIASES) : next;
}

function applyAliasAndParent(node: ConceptNode, label: string, parentNodeId?: string): ConceptNode {
  let next = node;
  if (normalizeLabel(node.label) !== normalizeLabel(label)) {
    const aliases = appendAlias(node.aliases, label);
    const changed =
      aliases.length !== node.aliases.length || aliases.some((alias, index) => alias !== node.aliases[index]);
    if (changed) next = { ...next, aliases };
  }
  if (parentNodeId !== undefined && parentNodeId !== node.id) {
    const parentIds = mergeParentPaths(next.parentIds, parentNodeId);
    if (parentIds.length !== next.parentIds.length) next = { ...next, parentIds };
  }
  return next;
}

export interface ConceptNodeWithAliasesInput {
  label: string;
  granularity?: number;
  /** 到达路径的父节点：复用既有节点时把父路径追加进 parentIds（§6.6 谱系累积）。 */
  parentNodeId?: string;
  allowT9?: boolean;
  timeoutMs?: number;
  gateway?: LlmGateway;
  now?: () => number;
}

export interface ConceptNodeWithAliasesResult {
  nodeId: string;
  created: boolean;
  via: IdentityVia;
}

/**
 * 用户显式动作（点关键词下钻 / 学这个关键词）专用的「带别名判定的取节点」：
 * 命中既有概念就复用（顺带把本次 label 记成别名、追加父路径），否则新建。
 * 与 resolveOrCreateConceptNode 的差别：这个允许调 T9（异步）；那个必须同步（测量流程）。
 */
export async function resolveConceptNodeWithAliases(
  input: ConceptNodeWithAliasesInput,
): Promise<ConceptNodeWithAliasesResult> {
  const label = input.label.trim();
  if (label.length === 0) throw new Error('概念 label 不能为空');
  const identity = await resolveConceptIdentity(label, {
    ...(input.allowT9 === undefined ? {} : { allowT9: input.allowT9 }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  if (identity.nodeId !== undefined) {
    const node = useCognitionStore.getState().nodes[identity.nodeId];
    if (node !== undefined) {
      const next = applyAliasAndParent(node, label, input.parentNodeId);
      if (next !== node) useCognitionStore.getState().upsertNode(next);
      return { nodeId: node.id, created: false, via: identity.via };
    }
  }

  const granularity = input.granularity ?? 1;
  const node = createConceptNode({
    label,
    kind: granularity === 0 ? 'direction' : 'keyword',
    granularity,
    canonicalKey: identity.canonicalKey,
    parentIds: input.parentNodeId === undefined ? [] : [input.parentNodeId],
    model: getSettings().mockMode ? 'mock' : getSettings().model,
  });
  useCognitionStore.getState().upsertNode(node);
  return { nodeId: node.id, created: true, via: 'new' };
}
