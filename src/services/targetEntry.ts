/**
 * 定向直达（OUTLINE-M13，用户 m13067）：
 * 用户已经知道要学什么时，直接点名一个方向/知识点，跳过「选方向 → 小测」。
 *
 * 本文件是纯逻辑 + 一个落库入口（openTarget）：
 * - normalizeTargetQuery / inferTargetKind / findExistingTarget / suggestTargets 都是纯函数（0 token、本地联想）；
 * - openTarget 复用 M7.3 的三层同一性判定（resolveConceptNodeWithAliases），再连父边、压内容站；
 * - 不写测量证据、不改 mastery、不 navigate —— 导航与 UI 交调用方（与 keywordNav 同构）。
 */
import { canonicalKeyOf, normalizeLabel } from '@/lib/canonicalKey';
import { DIRECTION_POOL } from '@/lib/demo';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { ConceptNode, Mastery, UserNodeState } from '@/types';
import { resolveConceptNodeWithAliases, type IdentityVia } from './identity';
import { linkChildToParent } from './hierarchy';
import type { LlmGateway } from './llm';
import type { TermEntry } from './termIndex';
import { openNodeContent } from './viewNavigator';

export type TargetKind = 'direction' | 'concept';
export type TargetSuggestionSource = 'node' | 'pool' | 'term' | 'new';

export interface TargetSuggestion {
  /** 选它之后会建/复用的层级：方向（granularity 0）还是知识点（granularity 2）。术语只开简介窗，不建节点。 */
  kind: TargetKind | 'term';
  label: string;
  canonicalKey: string;
  source: TargetSuggestionSource;
  nodeId?: string;
  termKey?: string;
  mastery?: Mastery;
  visitCount?: number;
  granularity?: number;
}

export type NormalizeTargetResult =
  | { ok: true; label: string; canonicalKey: string }
  | { ok: false; reason: string };

/** 输入上限（字）：再长就不像「一个方向/知识点」了。 */
export const TARGET_MAX_LENGTH = 40;
/** 联想条数上限（含末条「新建」）。 */
export const TARGET_SUGGESTION_LIMIT = 8;
/** 上次定向选过的归属方向（D7，localStorage；不进导出）。 */
export const TARGET_PARENT_STORAGE_KEY = 'kn:target-parent';
/** 归属方向里「方向池里还没建节点」的条目前缀（确认时自动建成方向节点）。 */
export const TARGET_PARENT_POOL_PREFIX = 'pool:';

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/u;

function listOfNodes(nodes: Readonly<Record<string, ConceptNode>> | readonly ConceptNode[]): ConceptNode[] {
  return Array.isArray(nodes) ? [...nodes] : Object.values(nodes);
}

/**
 * 归一输入：去首尾空白、折叠连续空白；拒空 / 控制字符 / 少于 2 字 / 多于 40 字 / 纯标点。
 * 返回 canonicalKey 供去重与后续 identity 判定使用（与 resolveConceptNodeWithAliases 同源）。
 */
export function normalizeTargetQuery(raw: string): NormalizeTargetResult {
  const collapsed = raw.replace(/\s+/gu, ' ').trim();
  if (collapsed.length === 0) return { ok: false, reason: '请输入想学的方向或知识点' };
  if (CONTROL_CHARS.test(collapsed)) return { ok: false, reason: '输入里不能包含控制字符' };
  const length = Array.from(collapsed).length;
  if (length < 2) return { ok: false, reason: '至少输入 2 个字' };
  if (length > TARGET_MAX_LENGTH) return { ok: false, reason: '最多 ' + TARGET_MAX_LENGTH + ' 个字，短一点更容易找到' };
  if (normalizeLabel(collapsed).length === 0) return { ok: false, reason: '至少包含一个文字或数字' };
  return { ok: true, label: collapsed, canonicalKey: canonicalKeyOf(collapsed) };
}

/**
 * 在既有节点里按「确定性层」找目标：canonicalKey 精确 → label 归一 → aliases 归一。
 * 与 identity.ts 的确定性层同一口径（不含 T9），供确认门判断「学过没有」。
 */
export function findExistingTarget(
  label: string,
  nodes: Readonly<Record<string, ConceptNode>> | readonly ConceptNode[],
): ConceptNode | undefined {
  const list = listOfNodes(nodes);
  const key = canonicalKeyOf(label);
  const normalized = normalizeLabel(label);
  const byKey = list.find((node) => node.canonicalKey === key);
  if (byKey !== undefined) return byKey;
  if (normalized.length === 0) return undefined;
  return list.find((node) => normalizeLabel(node.label) === normalized)
    ?? list.find((node) => node.aliases.some((alias) => normalizeLabel(alias) === normalized));
}

/**
 * 推断「新输入」该按方向还是知识点处理（D6）：
 * 已有节点沿用它的层级；命中方向池 → 方向；其余 → 知识点（自由输入默认更细）。
 */
export function inferTargetKind(
  label: string,
  nodes: Readonly<Record<string, ConceptNode>> | readonly ConceptNode[],
  pool: readonly string[] = DIRECTION_POOL,
): TargetKind {
  const existing = findExistingTarget(label, nodes);
  if (existing !== undefined) return existing.kind === 'direction' ? 'direction' : 'concept';
  const normalized = normalizeLabel(label);
  if (normalized.length > 0 && pool.some((item) => normalizeLabel(item) === normalized)) return 'direction';
  return 'concept';
}

/**
 * 联想匹配分（0 = 不匹配）。纯字符串计算，保证「机器」也能找到「计算机 / 机械工程」：
 * 精确 > 前缀 > 子串 > 子序列 > 字符覆盖率 ≥ 一半。
 */
function matchScore(text: string, queryNorm: string): number {
  const tn = normalizeLabel(text);
  if (tn.length === 0 || queryNorm.length === 0) return 0;
  if (tn === queryNorm) return 100;
  if (tn.startsWith(queryNorm)) return 80;
  if (tn.includes(queryNorm)) return 60;
  if (queryNorm.length >= 2) {
    let index = 0;
    for (const ch of tn) {
      if (ch === queryNorm[index]) index += 1;
      if (index === queryNorm.length) break;
    }
    if (index === queryNorm.length) return 40;
  }
  const chars = new Set(Array.from(queryNorm));
  let hit = 0;
  for (const ch of chars) if (tn.includes(ch)) hit += 1;
  return hit / chars.size >= 0.5 ? 20 : 0;
}

function bestScore(label: string, aliases: readonly string[], queryNorm: string): number {
  let best = matchScore(label, queryNorm);
  for (const alias of aliases) {
    const score = matchScore(alias, queryNorm);
    if (score > best) best = score;
  }
  return best;
}

export interface SuggestTargetsInput {
  query: string;
  nodes: Readonly<Record<string, ConceptNode>> | readonly ConceptNode[];
  states?: Readonly<Record<string, UserNodeState>>;
  pool?: readonly string[];
  terms?: readonly TermEntry[];
  limit?: number;
  /**
   * 检索后端（fuse.js）按相关度返回的节点 id；给了就只用这些做节点命中（TargetPicker 用），
   * 不给则本地按 matchScore 匹配（纯函数单测与降级路径）。
   */
  nodeIds?: readonly string[];
}

/**
 * 本地联想（0 token）：已学节点 → 方向池 → 术语库 → 新建项。
 * 排序：节点按访问次数降序、其余按中文序；同一 canonicalKey 只留优先级最高的一条（node > pool > term）；
 * 末条恒为新建项（query 合法且不与既有条目重复时），总数 ≤ limit。
 */
export function suggestTargets(input: SuggestTargetsInput): TargetSuggestion[] {
  const limit = Math.max(1, Math.min(20, Math.trunc(input.limit ?? TARGET_SUGGESTION_LIMIT)));
  const rawQuery = input.query.trim();
  if (rawQuery.length === 0) return [];
  const queryNorm = normalizeLabel(rawQuery);
  if (queryNorm.length === 0) return [];

  const list = listOfNodes(input.nodes);
  const states = input.states ?? {};
  const pool = input.pool ?? DIRECTION_POOL;
  const terms = input.terms ?? [];
  const seen = new Set<string>();
  const existing: TargetSuggestion[] = [];
  const pushExisting = (suggestion: TargetSuggestion): void => {
    if (seen.has(suggestion.canonicalKey)) return;
    seen.add(suggestion.canonicalKey);
    existing.push(suggestion);
  };

  // ① 已学节点（检索后端命中或本地匹配；后端结果保持传入顺序参与排序前的筛选）
  let nodeHits: ConceptNode[];
  if (input.nodeIds !== undefined) {
    const byId = new Map(list.map((node) => [node.id, node]));
    nodeHits = input.nodeIds
      .map((id) => byId.get(id))
      .filter((node): node is ConceptNode => node !== undefined);
  } else {
    nodeHits = list.filter((node) => bestScore(node.label, node.aliases, queryNorm) > 0);
  }
  nodeHits = [...nodeHits].sort((a, b) => {
    const diff = (states[b.id]?.visitCount ?? 0) - (states[a.id]?.visitCount ?? 0);
    return diff !== 0 ? diff : a.label.localeCompare(b.label, 'zh-Hans-CN');
  });
  for (const node of nodeHits) {
    const state = states[node.id];
    pushExisting({
      kind: node.kind === 'direction' ? 'direction' : 'concept',
      label: node.label,
      canonicalKey: node.canonicalKey,
      source: 'node',
      nodeId: node.id,
      mastery: state?.mastery ?? 'unknown',
      visitCount: state?.visitCount ?? 0,
      granularity: node.granularity,
    });
  }

  // ② 方向池（36 个真学科；纯数据，不调模型）
  const poolHits = pool
    .filter((item) => matchScore(item, queryNorm) > 0)
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  for (const item of poolHits) {
    pushExisting({
      kind: 'direction',
      label: item,
      canonicalKey: canonicalKeyOf(item),
      source: 'pool',
      granularity: 0,
    });
  }

  // ③ 术语库（只开简介悬浮窗，不建节点）
  const termHits = terms
    .filter((term) => matchScore(term.label, queryNorm) > 0)
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
  for (const term of termHits) {
    pushExisting({
      kind: 'term',
      label: term.label,
      canonicalKey: canonicalKeyOf(term.label),
      source: 'term',
      termKey: term.key,
    });
  }

  // ④ 新建项：任何合法输入都有出口
  const normalized = normalizeTargetQuery(rawQuery);
  if (!normalized.ok) return existing.slice(0, limit);
  const newItem: TargetSuggestion = {
    kind: inferTargetKind(normalized.label, list, pool),
    label: normalized.label,
    canonicalKey: normalized.canonicalKey,
    source: 'new',
  };
  if (existing.some((item) => item.canonicalKey === newItem.canonicalKey)) {
    // 新建项与既有条目同键（例如输入的就是方向池里的学科）：既有条目已经提供了出口
    return existing.slice(0, limit);
  }
  const head = existing.slice(0, Math.max(0, limit - 1));
  return head.length < limit ? [...head, newItem] : head;
}

export interface OpenTargetInput {
  label: string;
  kind: TargetKind;
  /** 归属方向节点 id：给了就连 parentIds + parent 边（幂等）。 */
  parentNodeId?: string;
  /** 以下仅供测试注入：生产代码走默认网关与默认超时。 */
  gateway?: LlmGateway;
  allowT9?: boolean;
  timeoutMs?: number;
  now?: () => number;
}

export interface OpenTargetResult {
  nodeId: string;
  created: boolean;
  /** 复用时靠哪一层命中（'new' 表示新建）。 */
  reusedVia: IdentityVia;
  /** 是否确实挂到了给定父节点下。 */
  parentLinked: boolean;
}

/**
 * 定向直达的落库入口：归一 → 复用/新建（三层同一性）→ 连父边 → 压内容站。
 * 不写测量证据、不改 mastery、不 navigate；已有节点不因本次选择的 kind 改写层级（D6）。
 */
export async function openTarget(input: OpenTargetInput): Promise<OpenTargetResult> {
  const normalized = normalizeTargetQuery(input.label);
  if (!normalized.ok) throw new Error(normalized.reason);
  const granularity = input.kind === 'direction' ? 0 : 2;

  const resolved = await resolveConceptNodeWithAliases({
    label: normalized.label,
    granularity,
    ...(input.parentNodeId === undefined ? {} : { parentNodeId: input.parentNodeId }),
    ...(input.allowT9 === undefined ? {} : { allowT9: input.allowT9 }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  if (input.parentNodeId !== undefined && input.parentNodeId !== resolved.nodeId) {
    linkChildToParent(input.parentNodeId, resolved.nodeId);
  }
  const child = useCognitionStore.getState().nodes[resolved.nodeId];
  const parentLinked = input.parentNodeId !== undefined && child !== undefined && child.parentIds.includes(input.parentNodeId);
  openNodeContent(resolved.nodeId);
  return { nodeId: resolved.nodeId, created: resolved.created, reusedVia: resolved.via, parentLinked };
}

/** 某个 label 作为父节点时的 token：已有节点用 id，否则用「方向池前缀」（确认时自动建成方向节点）。 */
export function parentTokenForLabel(
  label: string,
  nodes: Readonly<Record<string, ConceptNode>> | readonly ConceptNode[],
): string {
  const existing = findExistingTarget(label, nodes);
  return existing !== undefined ? existing.id : TARGET_PARENT_POOL_PREFIX + label;
}

/** 读上次定向选过的归属（无 window / 隐私模式 / 脏值一律当没有）。 */
export function readTargetParent(): string {
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } }).localStorage;
    const value = storage?.getItem(TARGET_PARENT_STORAGE_KEY);
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

/** 记上次定向选过的归属（空串 = 清掉；配额满/不可用静默忽略）。 */
export function writeTargetParent(value: string): void {
  try {
    const storage = (globalThis as { localStorage?: { setItem(key: string, value: string): void; removeItem(key: string): void } }).localStorage;
    if (storage === undefined) return;
    if (value.length === 0) storage.removeItem(TARGET_PARENT_STORAGE_KEY);
    else storage.setItem(TARGET_PARENT_STORAGE_KEY, value);
  } catch {
    // 隐私模式 / 配额满：不记忆也不影响本次直达
  }
}
