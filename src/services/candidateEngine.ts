/**
 * 候选批生成与刷新（OUTLINE §6.2 / §7.2 T5，M2）。
 *
 * 职责边界：
 * - 只读 cognitionStore（节点 / 谱系状态 / 历史批次）与 settingsStore（candidateCount）；
 *   唯一写入是 cognitionStore.addBatch —— 候选是「预节点」，本层绝不建节点、不压视图栈。
 * - LLM 一律经 LlmGateway（T5）；gateway 的 LlmError 原样上抛（§11.3 由页面决定降级），
 *   本层绝不吞错、也绝不编造候选凑数（§6.2 / §6.7 第 9 条拼造禁令）。
 *
 * 规则落码（每条对应 OUTLINE 原句）：
 * 1. 进入节点 → T5 生成一批：count = settings.candidateCount（默认 5），
 *    配比默认 2 垂直 + 2 水平 + 1 wildcard（按 count 等比，见 candidateMix）。
 * 2. 过滤：label 归一后命中「同父历史批 label / 现有节点 label·canonicalKey·别名 /
 *    已掌握（mastery=applied 且 confidence>0.8）」→ 剔除。
 * 3. 过滤后 <3 张 → 把被剔除的 label 并入 exclude 再生成一次；仍不足则
 *    「有几张给几张」，不补、不编（§6.2 / §11.3）。
 * 4. 刷新（H5）：refreshIndex = 同父上一批 +1；新批与上一批交集 ≥3 → 把上一批 label
 *    全量并入 exclude 重生成一次；第二次仍 ≥3 也接收，绝不无限重试。
 *
 * 两条「重生成一次」合并成同一个重试上限（最多 2 次 T5 调用）：规则 3 与规则 4 都只允许
 * 一次重试，分开实现会让最坏情况烧到 3 次，与「最多一次」的措辞不符。
 *
 * 为什么 H5 的交集校验放在「本地过滤前」：过滤本身已保证用户可见批次不含历史 label
 * （历史 label 在 exclude 清单里，也会被本地过滤），若对过滤后的批次做交集校验，
 * 结果恒为 0、规则永远不触发。§6.2 的原意是校验「模型是否真的整批换了方向与粒度」，
 * 所以这里对 T5 原始输出做交集判定 —— 只有模型无视排除清单、拿上一批原样交差时才会命中。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { llmGateway } from '@/services/llm';
import type { LlmGateway, T5Input } from '@/services/llm';
import { useCognitionStore } from '@/stores/cognitionStore';
import { getSettings } from '@/stores/settingsStore';
import type { CandidateBatch, CandidateItem, ConceptNode, Mastery, UserNodeState } from '@/types';
import { createCandidateBatch } from '@/types/factories';

/** 候选批最少张数：低于它就要带更严格约束重生成一次（OUTLINE §6.2）。 */
const MIN_CANDIDATES = 3;

/** H5：新批与上一批 label 交集达到该值，视为「没有整批换」（OUTLINE §6.2）。 */
const REFRESH_OVERLAP_THRESHOLD = 3;

/** mastery 计数摘要的展示顺序与中文名（按「已掌握 → 没学过」由强到弱）。 */
const MASTERY_LABELS: ReadonlyArray<readonly [Mastery, string]> = [
  ['applied', '已掌握'],
  ['understood', '已理解'],
  ['blurry', '模糊'],
  ['confused', '混淆'],
  ['unknown', '没学过'],
];

export interface CandidateEngineOptions {
  /** 注入网关（测试 / 离线装配用）；缺省用全局 llmGateway。 */
  gateway?: LlmGateway;
  /** 注入时钟（批次 generatedAt，测试可断言）；缺省 Date.now。 */
  now?: () => number;
}

/**
 * 「已掌握」键集合（OUTLINE §6.2：applied 且 confidence>0.8，恰好 0.8 不算）。
 * 状态指向的节点不存在（已合并/删除）时跳过 —— 避免把脏 nodeId 带进候选排除逻辑。
 */
export function masteredKeySet(
  nodes: Record<string, ConceptNode>,
  states: Record<string, UserNodeState>,
): Set<string> {
  const mastered = new Set<string>();
  for (const state of Object.values(states)) {
    if (state.mastery !== 'applied' || state.confidence <= 0.8) continue;
    const node = nodes[state.nodeId];
    if (node === undefined) continue;
    mastered.add(node.canonicalKey);
  }
  return mastered;
}

/** 一组字符串的归一化键集合（调用方可能传 label、canonicalKey 或混写）。 */
function normalizedKeys(values: Iterable<string>): Set<string> {
  const keys = new Set<string>();
  for (const value of values) {
    if (value.length === 0) continue;
    keys.add(canonicalKeyOf(value));
  }
  return keys;
}

/** 候选参与比对的所有键：label 归一键 + 模型给的 canonicalKey（防模型自造键绕过去重）。 */
function candidateKeys(item: CandidateItem): string[] {
  const keys = new Set<string>([canonicalKeyOf(item.label)]);
  if (item.canonicalKey.length > 0) keys.add(canonicalKeyOf(item.canonicalKey));
  return [...keys];
}

/**
 * 候选过滤（纯函数，单测直测）：label 归一键或 canonicalKey 任一命中
 * 现有节点键 / 已掌握键 / 同父历史 label → 剔除（OUTLINE §6.2）。
 */
export function filterCandidateItems(
  items: CandidateItem[],
  ctx: { existingKeys: ReadonlySet<string>; masteredKeys: ReadonlySet<string>; historyLabels: ReadonlySet<string> },
): CandidateItem[] {
  const existing = normalizedKeys(ctx.existingKeys);
  const mastered = normalizedKeys(ctx.masteredKeys);
  const history = normalizedKeys(ctx.historyLabels);
  return items.filter((item) =>
    candidateKeys(item).every((key) => !existing.has(key) && !mastered.has(key) && !history.has(key)),
  );
}

/**
 * 两批 label 的归一化交集是否达到阈值（H5：默认 3 张即视为「没换批」）。
 * 归一化后按概念键比对，重复 label 只计一次。
 */
export function labelsOverlap(a: readonly string[], b: readonly string[], threshold = 3): boolean {
  if (threshold <= 0) return true;
  const left = new Set(a.map((label) => canonicalKeyOf(label)));
  if (left.size === 0) return false;
  const counted = new Set<string>();
  let overlap = 0;
  for (const label of b) {
    const key = canonicalKeyOf(label);
    if (!left.has(key) || counted.has(key)) continue;
    counted.add(key);
    overlap += 1;
    if (overlap >= threshold) return true;
  }
  return false;
}

/** 同一父节点下「上一批」：refreshIndex 最大，同序号按 generatedAt、id 兜底保证确定性。 */
function latestBatchFor(
  batches: Record<string, CandidateBatch>,
  parentNodeId: string,
): CandidateBatch | undefined {
  let latest: CandidateBatch | undefined;
  for (const batch of Object.values(batches)) {
    if (batch.parentNodeId !== parentNodeId) continue;
    if (latest === undefined) {
      latest = batch;
      continue;
    }
    if (batch.refreshIndex !== latest.refreshIndex) {
      if (batch.refreshIndex > latest.refreshIndex) latest = batch;
      continue;
    }
    if (batch.generatedAt !== latest.generatedAt) {
      if (batch.generatedAt > latest.generatedAt) latest = batch;
      continue;
    }
    if (batch.id > latest.id) latest = batch;
  }
  return latest;
}

/** 同父全部历史批次的 label（按批序、归一化去重，保留首次出现的写法）。 */
function historyLabelsOf(batches: Record<string, CandidateBatch>, parentNodeId: string): string[] {
  const ordered = Object.values(batches)
    .filter((batch) => batch.parentNodeId === parentNodeId)
    .sort(
      (left, right) =>
        left.refreshIndex - right.refreshIndex ||
        left.generatedAt - right.generatedAt ||
        (left.id < right.id ? -1 : 1),
    );
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const batch of ordered) {
    for (const item of batch.items) {
      const key = canonicalKeyOf(item.label);
      if (seen.has(key)) continue;
      seen.add(key);
      labels.push(item.label);
    }
  }
  return labels;
}

/** 现有节点身份（label / canonicalKey / aliases）：既是 T5 排除清单，也是本地过滤的现有键集。 */
function nodeIdentity(nodes: Record<string, ConceptNode>): { labels: string[]; keys: Set<string> } {
  const keys = new Set<string>();
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const node of Object.values(nodes)) {
    for (const value of [node.label, node.canonicalKey, ...node.aliases]) {
      if (value.length === 0) continue;
      const key = canonicalKeyOf(value);
      keys.add(key);
      if (seen.has(key)) continue;
      seen.add(key);
      labels.push(value);
    }
  }
  return { labels, keys };
}

/** 按 mastery 计数写一句自然语言摘要（T5 的 masterySummary 输入，§6.2）。 */
function summarizeMastery(
  nodes: Record<string, ConceptNode>,
  states: Record<string, UserNodeState>,
): string {
  const counts = new Map<Mastery, number>();
  for (const state of Object.values(states)) {
    if (nodes[state.nodeId] === undefined) continue;
    counts.set(state.mastery, (counts.get(state.mastery) ?? 0) + 1);
  }
  if (counts.size === 0) return '暂无掌握记录（还没有任何概念状态）';
  return MASTERY_LABELS.map(([mastery, label]) => label + ' ' + String(counts.get(mastery) ?? 0) + ' 个').join('、');
}

/** 候选配比：默认 5 张时正好 2 垂直 + 2 水平 + 1 wildcard（§6.2）。 */
function candidateMix(count: number): { vertical: number; horizontal: number; wildcard: number } {
  const vertical = Math.max(1, Math.round(count * 0.4));
  const horizontal = Math.max(1, Math.round(count * 0.4));
  const wildcard = Math.max(0, count - vertical - horizontal);
  return { vertical, horizontal, wildcard };
}

/**
 * 归一化候选并去重（§6.6 不变式：canonicalKey = label 归一化）。
 * 模型偶尔自成一套键：这里统一校正，否则同一概念会以两个键出现（重复候选 / 过滤失效）。
 */
function normalizeCandidates(items: readonly CandidateItem[]): CandidateItem[] {
  const seen = new Set<string>();
  const normalized: CandidateItem[] = [];
  for (const item of items) {
    const canonicalKey = canonicalKeyOf(item.label);
    if (seen.has(canonicalKey)) continue;
    seen.add(canonicalKey);
    normalized.push({ ...item, canonicalKey });
  }
  return normalized;
}

/**
 * 生成一批候选（T5）并落库为 CandidateBatch（OUTLINE §6.2 / §7.2 T5）。
 *
 * @throws Error 父节点不存在（中文原因）；LlmError T5 失败原样上抛。
 */
export async function generateCandidateBatch(
  params: { parentNodeId: string; refresh?: boolean; signal?: AbortSignal },
  options: CandidateEngineOptions = {},
): Promise<{ batch: CandidateBatch; filteredOut: number; regenerated: boolean }> {
  if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const gateway = options.gateway ?? llmGateway;
  const now = options.now ?? (() => Date.now());
  const store = useCognitionStore.getState();
  const parent = store.nodes[params.parentNodeId];
  if (parent === undefined) {
    throw new Error('候选生成失败：父节点不存在（' + params.parentNodeId + '）');
  }

  const count = getSettings().candidateCount;
  const mix = candidateMix(count);
  const refresh = params.refresh === true;

  const previousBatch = latestBatchFor(store.batches, parent.id);
  const previousLabels = previousBatch === undefined ? [] : previousBatch.items.map((item) => item.label);
  // refreshIndex：0 = 首批；刷新取上一批 +1。同一父节点被重复生成（失败后重试/重入）也递增，
  // 避免出现两个同序号批次、「上一批」择一不确定（H5 的 refreshIndex 语义）。
  const refreshIndex = previousBatch === undefined ? 0 : previousBatch.refreshIndex + 1;

  const historyLabels = historyLabelsOf(store.batches, parent.id);
  const historyKeys = new Set(historyLabels.map((label) => canonicalKeyOf(label)));
  const identity = nodeIdentity(store.nodes);
  const masteredKeys = masteredKeySet(store.nodes, store.states);
  const masterySummary = summarizeMastery(store.nodes, store.states);

  const t5Node: T5Input['node'] = {
    label: parent.label,
    canonicalKey: parent.canonicalKey,
    ...(parent.summary === undefined ? {} : { summary: parent.summary }),
    granularity: parent.granularity,
  };

  // 排除清单 = 同父历史批 label + 现有节点 label/canonicalKey/别名
  // （按归一化去重，保留原写法便于模型理解）
  const excludeLabels: string[] = [];
  const excludedKeys = new Set<string>();
  const addExclude = (labels: readonly string[]): void => {
    for (const label of labels) {
      const key = canonicalKeyOf(label);
      if (excludedKeys.has(key)) continue;
      excludedKeys.add(key);
      excludeLabels.push(label);
    }
  };
  addExclude(historyLabels);
  addExclude(identity.labels);

  // 被本地过滤掉的候选：重生成时同样要排除，防止模型「换汤不换药」再交回来
  const rejectedKeys = new Set<string>();
  const rejectedLabels: string[] = [];
  let filteredOut = 0;

  const runAttempt = async (): Promise<{
    passed: CandidateItem[];
    rawLabels: string[];
  }> => {
    const result = await gateway.run(
      'T5',
      { node: t5Node, masterySummary, excludeLabels: [...excludeLabels], count, mix },
      params.signal === undefined ? undefined : { signal: params.signal },
    );
    const normalized = normalizeCandidates(result.output.items);
    const passed = filterCandidateItems(normalized, {
      existingKeys: identity.keys,
      masteredKeys,
      historyLabels: new Set<string>([...historyKeys, ...rejectedKeys]),
    });
    const passedKeys = new Set(passed.map((item) => item.canonicalKey));
    for (const item of normalized) {
      if (passedKeys.has(item.canonicalKey)) continue;
      rejectedKeys.add(item.canonicalKey);
      rejectedLabels.push(item.label);
    }
    // 归一化判重 + 本地过滤掉的数量（累计，含重生成前的尝试）
    filteredOut += result.output.items.length - passed.length;
    return { passed, rawLabels: result.output.items.map((item) => item.label) };
  };

  const first = await runAttempt();
  if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  let chosen = first;
  let regenerated = false;

  // 规则 3：过滤后 <3 张 → 被剔除 label 并入 exclude 再生成一次；
  // 规则 4（H5）：刷新且与上一批 raw 交集 ≥3 → 上一批 label 全量并入 exclude 再生成一次。
  // 两者共用这一次重试（最多 2 次 T5 调用）；重试后不论 raw 结果如何都接收，不无限重试。
  // 注意：交集校验用的是 raw（过滤前）label；而**可见批 chosen.passed 恒与历史批 disjoint**——
  // filterCandidateItems 已按 historyLabels（含上一批全部 label）剔除，故 H5 的用户可见保证
  // （整批全换、不重复）由本地过滤兜底，不依赖第二次 raw 是否仍交集 ≥3（MINOR-1 判定：无需再修）。
  const overlapPrevious =
    refresh && previousBatch !== undefined && labelsOverlap(first.rawLabels, previousLabels, REFRESH_OVERLAP_THRESHOLD);
  if (overlapPrevious || first.passed.length < MIN_CANDIDATES) {
    addExclude(rejectedLabels);
    addExclude(previousLabels);
    for (const label of previousLabels) rejectedKeys.add(canonicalKeyOf(label));
    chosen = await runAttempt();
    regenerated = true;
  }

  const batch = createCandidateBatch({ parentNodeId: parent.id, items: chosen.passed, refreshIndex });
  // createCandidateBatch 用真实 Date.now 打 generatedAt；注入时钟时以注入值为准（测试可断言）
  const stamped: CandidateBatch = { ...batch, generatedAt: now() };
  if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  useCognitionStore.getState().addBatch(stamped);
  return { batch: stamped, filteredOut, regenerated };
}
