/**
 * 点候选 → 建壳节点 → 打开内容页（OUTLINE §6.2 / §6.6 / §6.3，M2）。
 *
 * 候选只是「预节点」（§6.2）：点击时才落成 ConceptNode，并触发 T6（懒生成）。
 * 复用与去重（§6.6）顺序：
 * 1. 候选自带 nodeId 且节点还在 → 直接用；
 * 2. 现有节点里 canonicalKey 完全一致 → 复用（同概念多路径只追加 parentIds，不建新节点）；
 * 3. T9 别名判定：certain=true 且命中现有概念键 → 复用该节点并把这个 label 记进 aliases；
 *    「保守不确定不合并」——T9 没给 certain 就仍然独立建节点（用户之后可手动合并）；
 * 4. 都没有 → 建壳节点：kind=keyword、granularity = 父节点 +1（封顶 3）、parentIds=[父节点]，
 *    并按候选 relation 建一条到父节点的边。
 *
 * 铁律 2 / H6：本层只写 cognitionStore 的节点与边，视图栈由 viewNavigator 负责；
 * 唯一压栈动作是 openCandidatePage 里显式调用 openNodeContent（记录 batchId，回退可恢复批次）。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { createConceptNode, createCandidateItem } from '@/types/factories';
import type { CandidateBatch, CandidateItem, ConceptNode, Edge, NodeKind } from '@/types';
import { useCognitionStore } from '@/stores/cognitionStore';
import { llmGateway } from '@/services/llm';
import type { LlmGateway } from '@/services/llm';
import { mergeParentPaths, resolveAliasesWithT9 } from '@/services/dedupe';
import { openNodeContent } from '@/services/viewNavigator';
import { linkChildToParent } from '@/services/hierarchy';

export { linkChildToParent };

/**
 * 候选落成节点时的粒度：父节点 +1，封顶 3（§5 granularity 上限）。
 * 层级关系由 LLM 的 relation 决定（m03556「让大模型去链接」）：只有 subtopic 才是「父 → 子」，
 * related / prerequisite / confusable / application 只建引用边，不写 parentIds —— 否则树会把
 * 同层相关概念画成子节点，看起来像用户下钻过。
 */
export const PARENT_RELATIONS: ReadonlySet<CandidateItem['relation']> = new Set<CandidateItem['relation']>(['subtopic']);
export const MAX_GRANULARITY = 3;

/** 候选 relation → 谱系边类型（OUTLINE §5 Edge.type）。 */
const EDGE_TYPE_BY_RELATION: Record<CandidateItem['relation'], Edge['type']> = {
  subtopic: 'parent',
  prerequisite: 'prerequisite',
  related: 'related',
  confusable: 'confusable',
  application: 'application',
};

export interface CandidateSelectionOptions {
  /** 注入网关（T9 别名判定）；缺省用全局 llmGateway。 */
  gateway?: LlmGateway;
  /** 关闭 T9（离线 / 测试用）：只按 canonicalKey 精确复用。 */
  skipAliasCheck?: boolean;
  /** 注入时钟（测试用）。 */
  now?: () => number;
}

export interface CandidateNodeResult {
  nodeId: string;
  created: boolean;
  /** new = 新建壳节点；existing = canonicalKey 命中；alias = T9 判定为别名；candidate = 候选自带 nodeId。 */
  matchedBy: 'new' | 'existing' | 'alias' | 'candidate';
  parentId: string;
  batchId: string;
  /** 实际落地的候选（canonicalKey 已按 §6.6 归一化）。 */
  item: CandidateItem;
}

function findNodeByCanonicalKey(canonicalKey: string, nodes: Record<string, ConceptNode>): ConceptNode | undefined {
  return Object.values(nodes).find((node) => node.canonicalKey === canonicalKey);
}

function connectCandidate(parent: ConceptNode, child: ConceptNode, relation: CandidateItem['relation']): void {
  if (parent.id === child.id) return; // 自环不建边（候选理论上不会指回自己，防脏数据）
  useCognitionStore.getState().addEdge({
    from: parent.id,
    to: child.id,
    type: EDGE_TYPE_BY_RELATION[relation],
  });
}

/** 把「父 → 子」的层级记到 parentIds 上；非 subtopic 关系不写（见 PARENT_RELATIONS）。 */
function appendParentIfHierarchical(
  node: ConceptNode,
  parentId: string,
  relation: CandidateItem['relation'],
): ConceptNode {
  if (!PARENT_RELATIONS.has(relation)) return node;
  const parentIds = mergeParentPaths(node.parentIds, parentId);
  if (parentIds.length === node.parentIds.length) return node;
  const next = { ...node, parentIds };
  useCognitionStore.getState().upsertNode(next);
  return next;
}

/** 从批次里取候选（canonicalKey 优先，其次 label 归一化后匹配）；找不到抛中文错误。 */
export function findCandidateItem(batch: CandidateBatch, key: string): CandidateItem {
  const exact = batch.items.find((item) => item.canonicalKey === key) ?? batch.items.find((item) => item.label === key);
  if (exact !== undefined) return exact;
  const normalized = canonicalKeyOf(key);
  const byKey = batch.items.find((item) => item.canonicalKey === normalized);
  if (byKey !== undefined) return byKey;
  throw new Error('候选不存在：批次 ' + batch.id + ' 里没有「' + key + '」');
}

/**
 * 解析候选要落到哪个节点（可能新建），不压视图栈 —— 供「预览 / 批量建点」等场景复用。
 * @throws Error 批次不存在 / 候选不存在（中文原因）；T9 失败原样上抛（页面决定是否跳过别名合并）。
 */
export async function resolveCandidateNode(
  batchId: string,
  key: string,
  options: CandidateSelectionOptions = {},
): Promise<CandidateNodeResult> {
  const store = useCognitionStore.getState();
  const batch = store.batches[batchId];
  if (batch === undefined) throw new Error('候选落点失败：批次不存在（batchId=' + batchId + '）');

  const parent = store.nodes[batch.parentNodeId];
  if (parent === undefined) throw new Error('候选落点失败：父节点不存在（nodeId=' + batch.parentNodeId + '）');

  const item = findCandidateItem(batch, key);
  const canonicalKey = canonicalKeyOf(item.label);

  // 1) 候选自带 nodeId（历史批次导入后可能已有节点）
  if (item.nodeId !== undefined && store.nodes[item.nodeId] !== undefined) {
    return { nodeId: item.nodeId, created: false, matchedBy: 'candidate', parentId: parent.id, batchId, item };
  }

  // 2) canonicalKey 精确命中：同概念多路径，只追加 parentIds、不建新节点
  const existing = findNodeByCanonicalKey(canonicalKey, store.nodes);
  if (existing !== undefined) {
    // 复用节点时若它还没有难度，把这一批候选给的难度补上（m06170）
    const withDifficulty = existing.difficulty === undefined && item.difficulty !== undefined
      ? { ...existing, difficulty: item.difficulty }
      : existing;
    if (withDifficulty !== existing) useCognitionStore.getState().upsertNode(withDifficulty);
    appendParentIfHierarchical(withDifficulty, parent.id, item.relation);
    connectCandidate(parent, withDifficulty, item.relation);
    return { nodeId: existing.id, created: false, matchedBy: 'existing', parentId: parent.id, batchId, item };
  }

  // 3) T9 别名判定（保守：只认 certain）
  if (options.skipAliasCheck !== true && Object.keys(store.nodes).length > 0) {
    const gateway = options.gateway ?? llmGateway;
    let aliases: Map<string, string>;
    try {
      aliases = await resolveAliasesWithT9({ gateway, newLabels: [item.label], nodes: Object.values(store.nodes) });
    } catch {
      // T9 网络/超时失败：跳过别名判定直接新建壳节点，避免候选点击死路（审计 MINOR-3）
      aliases = new Map();
    }
    const targetKey = aliases.get(item.label);
    const target = targetKey === undefined ? undefined : findNodeByCanonicalKey(canonicalKeyOf(targetKey), useCognitionStore.getState().nodes);
    if (target !== undefined) {
      const latest = useCognitionStore.getState().nodes[target.id] ?? target;
      const aliasesNext = latest.aliases.includes(item.label) ? latest.aliases : [...latest.aliases, item.label];
      const withAlias = { ...latest, aliases: aliasesNext };
      useCognitionStore.getState().upsertNode(withAlias);
      appendParentIfHierarchical(withAlias, parent.id, item.relation);
      connectCandidate(parent, latest, item.relation);
      return { nodeId: latest.id, created: false, matchedBy: 'alias', parentId: parent.id, batchId, item };
    }
  }

  // 4) 新建壳节点（内容懒生成：此时还没有 content）；只有 subtopic 才挂到父节点下面
  const node = createConceptNode({
    label: item.label,
    canonicalKey,
    kind: 'keyword' as NodeKind,
    granularity: Math.min(MAX_GRANULARITY, parent.granularity + 1),
    parentIds: PARENT_RELATIONS.has(item.relation) ? [parent.id] : [],
    // 难度随候选落成节点（m06170：知识树排序 + 学习时标注）
    ...(item.difficulty === undefined ? {} : { difficulty: item.difficulty }),
  });
  useCognitionStore.getState().upsertNode(node);
  connectCandidate(parent, node, item.relation);
  return { nodeId: node.id, created: true, matchedBy: 'new', parentId: parent.id, batchId, item };
}

/**
 * 用户点候选的完整动作：落点（可能新建）→ 压 node-content（带 batchId）。
 * 内容本身由 nodeContent.ensureNodeContent 懒生成，这里只负责「点开」。
 */
export async function openCandidatePage(
  batchId: string,
  key: string,
  options: CandidateSelectionOptions = {},
): Promise<CandidateNodeResult & { viewId: string }> {
  const result = await resolveCandidateNode(batchId, key, options);
  const entry = openNodeContent(result.nodeId, { batchId });
  return { ...result, viewId: entry.viewId };
}

/** 把 CandidateItem 归一化（导出给测试/调用方对齐 §6.6 canonicalKey 不变式）。 */
export function normalizeCandidate(item: CandidateItem): CandidateItem {
  return createCandidateItem({ ...item, canonicalKey: canonicalKeyOf(item.label) });
}
