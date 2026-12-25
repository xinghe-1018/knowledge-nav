/**
 * 节点内容（T6）装配与缓存（OUTLINE §6 / §7.2 / §8，M2）。
 *
 * 职责边界：
 * - 懒生成：候选只是预节点，只有用户点进节点内容页才调 T6（铁律 4）；
 * - 缓存交给网关（T6 cacheable，键含 canonicalKey + corrections + label + granularity + parentPath，
 *   见 gateway 的 contentKeyOf）；本层只在节点上存「已生成的内容」并判断是否需要重生成；
 * - 内容生成后的固定顺序（§8）：guardNodeContent（高风险领域强制 disputed）→ shouldSelfCheck
 *   为真时才跑 T10 自检；T10 的 issues 只如实返回给界面提示，**不自动改写正文**；
 * - 流式：传入 onDelta 时走网关 runStream（streamTextOf 只取 markdown），增量给界面渲染。
 *
 * 不臆造字段：T6 契约里没有的东西（比如 sources.verified）一律由 toContentSources 补 false。
 */
import { llmGateway, toContentSources } from '@/services/llm';
import type { LlmGateway } from '@/services/llm';
import { EXAMPLE_VERSION } from '@/lib/constants';
import { guardNodeContent, runContentSelfCheck, shouldSelfCheck } from '@/services/contentGuard';
import type { T10Issue } from '@/services/contentGuard';
import { useCognitionStore } from '@/stores/cognitionStore';
import { getSettings } from '@/stores/settingsStore';
import { looksLikeMockText } from '@/services/llm/mock/markers';
import type { ConceptNode, NodeContent, UserNodeState } from '@/types';

export interface NodeContentOptions {
  /** 注入网关（测试 / 离线装配用）；缺省用全局 llmGateway。 */
  gateway?: LlmGateway;
  /** 流式增量回调（收到的是到目前为止的 markdown 快照）。 */
  onDelta?: (markdownSnapshot: string) => void;
  /** 用户点了「重新生成」或纠错后重生成：忽略节点上已有的内容。 */
  force?: boolean;
  /** 注入时钟（测试用）。 */
  now?: () => number;
  /** 页面切走/重新请求时取消进行中的 T6/T10，避免陈旧结果写回。 */
  signal?: AbortSignal;
}

export interface NodeContentResult {
  content: NodeContent;
  /** T10 自检发现的问题（未自检则为空数组）。 */
  issues: T10Issue[];
  /** 本次是否真的调用了 T6（false = 命中节点上已有内容）。 */
  generated: boolean;
  /** 是否命中网关缓存（generated=true 时有意义）。 */
  cacheHit: boolean;
  /** 是否跑了 T10 自检。 */
  selfChecked: boolean;
}

/** 沿 parentIds 向上取标签路径（近 → 远，最多 6 层、去环），供 T6 理解上下文。 */
export function parentPathOf(nodeId: string, nodes: Record<string, ConceptNode>): string[] {
  const path: string[] = [];
  const seen = new Set<string>([nodeId]);
  let current = nodes[nodeId];
  while (current !== undefined && path.length < 6) {
    const parentId = current.parentIds.find((id) => !seen.has(id));
    if (parentId === undefined) break;
    seen.add(parentId);
    const parent = nodes[parentId];
    if (parent === undefined) break;
    path.push(parent.label);
    current = parent;
  }
  return path;
}

/**
 * 纠错注入（§8「用户纠错 → 注入重生成」）：取该节点上所有 correction 证据的 detail。
 * 只取 correction（质疑内容对不对），不掺 quiz/user-mark（那描述的是「我会不会」）。
 */
export function correctionsOf(state: UserNodeState | undefined): string[] {
  if (state === undefined) return [];
  return state.evidence
    .filter((item) => item.source === 'correction')
    .map((item) => item.detail)
    .filter((detail) => detail.trim().length > 0);
}

/** 组装 T6 输入（导出给测试与「为什么这次缓存没命中」排查用）。 */
export function buildNodeContentInput(node: ConceptNode, state: UserNodeState | undefined, nodes: Record<string, ConceptNode>) {
  const corrections = correctionsOf(state);
  return {
    label: node.label,
    canonicalKey: node.canonicalKey,
    granularity: node.granularity,
    parentPath: parentPathOf(node.id, nodes),
    ...(state === undefined
      ? {}
      : { userState: { mastery: state.mastery, exposure: state.exposure } }),
    ...(corrections.length === 0 ? {} : { corrections }),
  };
}

/**
 * 这份正文是不是 mock 期间生成的演示内容。
 * 新数据看 `mock` 标记；加标记之前就已落库的历史数据按 fixtures 文案指纹兜底识别，
 * 这样用户关掉 mock 后不会继续读到「演示关卡（mock）…」。
 */
export function isMockContent(content: NodeContent | null | undefined): boolean {
  if (content == null) return false;
  if (content.mock === true) return true;
  return looksLikeMockText(content.markdown, JSON.stringify(content.sources));
}

/**
 * 确保节点内容存在：节点上已有内容且未要求重生成 → 直接返回（不烧 token）。
 * 否则调 T6，过内容护栏并按需 T10 自检，最后写回节点。
 */
export async function ensureNodeContent(nodeId: string, options: NodeContentOptions = {}): Promise<NodeContentResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const store = useCognitionStore.getState();
  const node = store.nodes[nodeId];
  if (node === undefined) throw new Error('节点内容生成失败：节点不存在（nodeId=' + nodeId + '）');

  const staleMock = getSettings().mockMode !== true && isMockContent(node.content);
  // 例子契约版本（EXAMPLE_VERSION）：没有例子、或例子是旧规则生成的（缺 v / v 偏低）都算过期，
  // 下次打开时随正文重生成一次（正文本身不失效）；用户 m07577 反馈旧例子「完全不算是例子」。
  const missingExample =
    node.content !== undefined &&
    (node.content.example === undefined || (node.content.example.v ?? 0) < EXAMPLE_VERSION);
  if (node.content !== undefined && options.force !== true && !staleMock && !missingExample) {
    return { content: node.content, issues: [], generated: false, cacheHit: false, selfChecked: false };
  }
  return generateNodeContent(nodeId, options);
}

/** 强制调 T6 生成/重生成（懒生成 + 缓存都交给网关），并把结果写回节点。 */
export async function generateNodeContent(nodeId: string, options: NodeContentOptions = {}): Promise<NodeContentResult> {
  const store = useCognitionStore.getState();
  const node = store.nodes[nodeId];
  if (node === undefined) throw new Error('节点内容生成失败：节点不存在（nodeId=' + nodeId + '）');

  const gateway = options.gateway ?? llmGateway;
  const now = options.now ?? (() => Date.now());
  const input = buildNodeContentInput(node, store.states[nodeId], store.nodes);

  let result: { output: { markdown: string; sources: unknown; confidence: NodeContent['confidence']; disputed?: boolean; difficulty?: ConceptNode['difficulty']; example?: NodeContent['example'] }; cacheHit: boolean };
  // force（重新生成/纠错后）跳过网关缓存，确保真重烧而非命中旧输出（审计 MAJOR-1）
  const bypassCache = options.force === true;
  const requestOptions = {
    bypassCache,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  if (options.onDelta !== undefined) {
    result = await gateway.runStream('T6', input, { ...requestOptions, onDelta: options.onDelta });
  } else {
    result = await gateway.run('T6', input, requestOptions);
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const raw: NodeContent = {
    markdown: result.output.markdown,
    // 模型给的来源一律未核实（§5 / §8）
    sources: toContentSources(result.output.sources as never),
    confidence: result.output.confidence,
    ...(result.output.disputed === true ? { disputed: true } : {}),
    ...(result.output.example === undefined ? {} : { example: { ...result.output.example, v: EXAMPLE_VERSION } }),
    cachedAt: now(),
    ...(getSettings().mockMode === true ? { mock: true } : {}),
  };

  // §8：高风险领域（医疗/法律/金融等）强制标 disputed，界面据此提示「仅供参考」
  let content = guardNodeContent(raw, { label: node.label, markdown: raw.markdown });

  let issues: T10Issue[] = [];
  let selfChecked = false;
  if (shouldSelfCheck(content)) {
    selfChecked = true;
    try {
      const checked = await runContentSelfCheck(gateway, content, options.signal === undefined ? {} : { signal: options.signal });
      issues = checked.issues;
    } catch (error) {
      // 取消不是自检失败：不能吞掉后照常写回半截状态。
      if (options.signal?.aborted) throw error;
      // T10 自检失败不应丢弃已生成的 T6 正文：降级为「未自检」仍写回（审计 MINOR-7）
      selfChecked = false;
      issues = [];
    }
  }

  // 写回节点：内容缓存留在节点上（导出时随节点走，导入后免重生成）。
  // 重取最新节点再 spread，避免覆盖生成期间并发写入的 aliases/correction（审计 MINOR-6）
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  content = { ...content, cachedAt: now() };
  const latest = useCognitionStore.getState().nodes[nodeId] ?? node;
  // 难度（m06170）：T6 对「这个概念本身多难」的判断比候选阶段的估计更准，拿到就覆盖；
  // 模型没给就保留原值（节点上可能已有 T5 给的 difficulty）。
  const nextDifficulty = result.output.difficulty ?? latest.difficulty;
  useCognitionStore.getState().upsertNode({
    ...latest,
    content,
    ...(nextDifficulty === undefined ? {} : { difficulty: nextDifficulty }),
  });

  return { content, issues, generated: true, cacheHit: result.cacheHit, selfChecked };
}
