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
  const maxDistance = opts.maxDistance ?? DEFAULT_MAX_DISTANCE;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  if (limit <= 0) return [];
  const key = canonicalKeyOf(label);
  const results: SimilarNode[] = [];
  for (const node of nodes) {
    let best = node.canonicalKey === key ? 0 : Number.POSITIVE_INFINITY;
    if (best !== 0) {
      const candidates = [node.label, ...node.aliases];
      for (const candidate of candidates) {
        const distance = levenshteinDistance(key, canonicalKeyOf(candidate));
        if (distance < best) best = distance;
        if (best === 0) break;
      }
    }
    if (best <= maxDistance) results.push({ node, distance: best });
  }
  results.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance;
    if (a.node.label < b.node.label) return -1;
    if (a.node.label > b.node.label) return 1;
    return 0;
  });
  return results.slice(0, limit);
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
  const labels: string[] = [];
  const seenLabels = new Set<string>();
  for (const raw of input.newLabels) {
    const label = raw.trim();
    if (label.length === 0 || seenLabels.has(label)) continue;
    seenLabels.add(label);
    labels.push(label);
  }
  if (labels.length === 0 || input.nodes.length === 0) return aliases;

  // 取插入序尾部（最近加入）的 200 个，避免 >200 节点时最新概念被排除、漏判别名（审计 MAJOR-3）
  const existingNodes = input.nodes.slice(-MAX_T9_EXISTING_NODES).map(toExistingNodeSummary);
  const knownKeys = new Set(existingNodes.map((node) => node.canonicalKey));
  const batchSize = clampBatchSize(opts.batchSize);

  for (let start = 0; start < labels.length; start += batchSize) {
    const batch = labels.slice(start, start + batchSize);
    const result = await input.gateway.run('T9', { newLabels: batch, existingNodes });
    for (const alias of result.output.aliases) {
      if (alias.certain !== true) continue;
      const target = alias.existingCanonicalKey;
      if (target === null) continue;
      // 防模型编造：目标键必须是这次真的传进 existingNodes 的键，否则宁可不合并。
      if (!knownKeys.has(target)) continue;
      aliases.set(alias.newLabel, target);
    }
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
