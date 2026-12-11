/**
 * 节点同一性与去重（OUTLINE §6.6，保守合并）。
 *
 * 两层：
 * 1) `findSimilarNodes` —— 本地编辑距离排序（fastest-levenshtein），只做**候选提示**，
 *    给知识树「合并为同一概念」与 T9 结果做人工复核时排序用，绝不自动合并；
 * 2) `resolveAliasesWithT9` —— 批量别名判定（T9）。只有模型给出 certain=true 且
 *    existingCanonicalKey 确实存在于现有节点时才进入映射；拿不准一律保持独立节点
 *    （错并两个概念会污染谱系状态与证据链，漏并只是多一个节点，用户可手动合并）。
 *
 * 纯前端本地计算，无网络；T9 是唯一一次模型调用（不含重试，重试归网关）。
 */
import { distance as levenshteinDistance } from 'fastest-levenshtein';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { ConceptNode } from '@/types';
import type { LlmGateway } from './llm/gateway';

/** T9 输入里单条现有节点的摘要（本文件内部形状，与 zT9Input.existingNodes 对齐）。 */
interface ExistingNodeSummary {
  label: string;
  canonicalKey: string;
  summary?: string;
}

/** 相似节点条目：distance 为归一化 label 的最小编辑距离（同 canonicalKey 记 0）。 */
export interface SimilarNode {
  node: ConceptNode;
  distance: number;
}

/**
 * 相似度检索的**原始值**候选（M11.4）：worker 只能收可 structuredClone 的纯数据，
 * 不能收 ConceptNode 之外的类实例，也不会把整批节点搬过去，只搬 label 相关的三样。
 */
export interface SimilarCandidate {
  id: string;
  label: string;
  aliases?: readonly string[];
  /** 可选：调用方已有归一化键时直接给（省一次 canonicalKeyOf）。 */
  canonicalKey?: string;
}

/** 相似度命中的纯数据形状（与 SimilarNode 同序同值，只去掉节点对象）。 */
export interface SimilarHit {
  id: string;
  distance: number;
}

/** 默认编辑距离阈值：2 以内才认为是「可能同一个概念」的候选。 */
export const DEFAULT_MAX_DISTANCE = 2;
/** 默认最多返回 5 条（够人工判断，不刷屏）。 */
export const DEFAULT_LIMIT = 5;
/** T9 单批上限：一次最多 50 个新 label（控制 prompt 体积与 token）。 */
export const MAX_T9_BATCH_SIZE = 50;
/** T9 现有节点摘要上限：只传最近/最多的 200 个（OUTLINE §6.6）。 */
export const MAX_T9_EXISTING_NODES = 200;
/** 摘要截断长度：别名 + 原摘要拼起来不超过这个长度，避免 prompt 膨胀。 */
const SUMMARY_MAX_LENGTH = 120;

/**
 * 找相似节点：对 label 与每个节点的 label / aliases / canonicalKey 做 §6.6 归一化后比编辑距离，
 * 取最小距离；距离 ≤ maxDistance 的按距离升序返回，距离相同按 label 字典序（结果稳定可测）。
 * 相同 canonicalKey 一定是距离 0，排最前。
 */
export function findSimilarNodes(
  label: string,
  nodes: readonly ConceptNode[],
  opts: { maxDistance?: number; limit?: number } = {},
): SimilarNode[] {
  const hits = findSimilarLabels(
    label,
    nodes.map((node) => ({ id: node.id, label: node.label, aliases: node.aliases, canonicalKey: node.canonicalKey })),
    opts,
  );
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const results: SimilarNode[] = [];
  for (const hit of hits) {
    const node = byId.get(hit.id);
    if (node !== undefined) results.push({ node, distance: hit.distance });
  }
  return results;
}

/**
 * 相似度检索的**纯数据**版本（M11.4）：入参与产物都只有原始值，
 * 因此可以在 Web Worker 里跑，也能直接进 postMessage。
 * 判据与 findSimilarNodes 完全一致（后者就是它的节点版包装）：
 * 同 canonicalKey → 0；否则 label/aliases 归一化后的最小编辑距离；距离 ≤ maxDistance，
 * 按距离升序、同距按 label 字典序（输入顺序稳定）。
 */
export function findSimilarLabels(
  label: string,
  candidates: readonly SimilarCandidate[],
  opts: { maxDistance?: number; limit?: number } = {},
): SimilarHit[] {
  const maxDistance = opts.maxDistance ?? DEFAULT_MAX_DISTANCE;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  if (limit <= 0) return [];
  const key = canonicalKeyOf(label);
  const scored: Array<{ id: string; label: string; distance: number }> = [];
  for (const candidate of candidates) {
    const candidateKey = candidate.canonicalKey ?? canonicalKeyOf(candidate.label);
    let best = candidateKey === key ? 0 : Number.POSITIVE_INFINITY;
    if (best !== 0) {
      for (const value of [candidate.label, ...(candidate.aliases ?? [])]) {
        const distance = levenshteinDistance(key, canonicalKeyOf(value));
        if (distance < best) best = distance;
        if (best === 0) break;
      }
    }
    if (best <= maxDistance) scored.push({ id: candidate.id, label: candidate.label, distance: best });
  }
  scored.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance;
    if (a.label < b.label) return -1;
    if (a.label > b.label) return 1;
    return 0;
  });
  return scored.slice(0, limit).map(({ id, distance }) => ({ id, distance }));
}

/**
 * 现有节点 → T9 输入摘要。
 * zT9Input.existingNodes 只有 label / canonicalKey / summary 三个字段（没有 aliases），
 * 因此把别名折进 summary 文本，让模型仍能看到「这个概念又叫什么」，同时不越过契约。
 */
function toExistingNodeSummary(node: ConceptNode): ExistingNodeSummary {
  const aliases = node.aliases.filter((alias) => alias.trim().length > 0);
  const parts: string[] = [];
  if (aliases.length > 0) parts.push('别名：' + aliases.join('、'));
  if (node.summary !== undefined && node.summary.length > 0) parts.push(node.summary);
  const summary = parts.join('；').slice(0, SUMMARY_MAX_LENGTH);
  return {
    label: node.label,
    canonicalKey: node.canonicalKey,
    ...(summary.length === 0 ? {} : { summary }),
  };
}

function clampBatchSize(batchSize: number | undefined): number {
  if (batchSize === undefined || !Number.isFinite(batchSize)) return MAX_T9_BATCH_SIZE;
  return Math.min(MAX_T9_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/** T9 单条判定的原始形态：既区分「是别名」与「不是别名」，也保留「拿不准」。 */
export interface AliasVerdict {
  newLabel: string;
  /** 判为别名时给现有节点的 canonicalKey；null = 新概念。 */
  target: string | null;
  /** true = 模型确定（target 非空即别名，target 为 null 即确定不是）；false = 拿不准。 */
  certain: boolean;
  /**
   * 模型给了 target，但那个键不在这批 existingNodes 里（编造/过期），已被降级为 null。
   * 调用方据此区分「模型确定不是别名」与「模型说错了目标」——后者不能当确定判定缓存下来。
   */
  targetRejected: boolean;
}

/**
 * 调 T9 拿每个 label 的原始判定（M7.3：判决缓存需要区分「确定不是」与「拿不准」，
 * Map 形态丢掉了这个区别，所以单独暴露这一层）。
 * - 每批 ≤50 个 label，顺序调用（T9 不缓存，批量只为控制 prompt 体积）；
 * - 防模型编造：existingCanonicalKey 必须是这次真的传进 existingNodes 的键，否则降为 null；
 * - 没有任何新 label / 现有节点时返回空数组（调用方据此保持独立节点）。
 */
export async function queryAliasVerdicts(
  input: { gateway: LlmGateway; newLabels: string[]; nodes: readonly ConceptNode[] },
  opts: { batchSize?: number } = {},
): Promise<AliasVerdict[]> {
  const labels: string[] = [];
  const seenLabels = new Set<string>();
  for (const raw of input.newLabels) {
    const label = raw.trim();
    if (label.length === 0 || seenLabels.has(label)) continue;
    seenLabels.add(label);
    labels.push(label);
  }
  if (labels.length === 0 || input.nodes.length === 0) return [];

  // 取插入序尾部（最近加入）的 200 个，避免 >200 节点时最新概念被排除、漏判别名（审计 MAJOR-3）
  const existingNodes = input.nodes.slice(-MAX_T9_EXISTING_NODES).map(toExistingNodeSummary);
  const knownKeys = new Set(existingNodes.map((node) => node.canonicalKey));
  const batchSize = clampBatchSize(opts.batchSize);
  const verdicts: AliasVerdict[] = [];

  for (let start = 0; start < labels.length; start += batchSize) {
    const batch = labels.slice(start, start + batchSize);
    const result = await input.gateway.run('T9', { newLabels: batch, existingNodes });
    for (const alias of result.output.aliases) {
      const target = alias.existingCanonicalKey;
      // 防模型编造：目标键必须是这次真的传进 existingNodes 的键，否则宁可不合并。
      const safeTarget = target !== null && knownKeys.has(target) ? target : null;
      verdicts.push({
        newLabel: alias.newLabel,
        target: safeTarget,
        certain: alias.certain === true,
        targetRejected: target !== null && safeTarget === null,
      });
    }
  }
  return verdicts;
}

/**
 * 调 T9 判定新 label 是否为现有概念的别名，返回 newLabel → existingCanonicalKey 的映射。
 * - 每批 ≤50 个 label，顺序调用（T9 不缓存，批量只为控制 prompt 体积）；
 * - 只收 certain===true 且 existingCanonicalKey 非空、且该键确实在现有节点里的结果；
 * - 找不到（或没有任何新 label / 现有节点）返回空 Map，调用方据此保持独立节点。
 */
export async function resolveAliasesWithT9(
  input: { gateway: LlmGateway; newLabels: string[]; nodes: readonly ConceptNode[] },
  opts: { batchSize?: number } = {},
): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  for (const verdict of await queryAliasVerdicts(input, opts)) {
    if (verdict.certain && verdict.target !== null) aliases.set(verdict.newLabel, verdict.target);
  }
  return aliases;
}

/**
 * 同一概念多条到达路径：parentIds 去重追加（§6.6「复用 nodeId，parentIds 追加，谱系状态累积」）。
 * 返回新数组，不改入参（store 侧再写入）。
 */
export function mergeParentPaths(parentIds: readonly string[], incoming: string): string[] {
  return parentIds.includes(incoming) ? [...parentIds] : [...parentIds, incoming];
}
