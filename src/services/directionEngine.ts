/**
 * 方向层「换一批」（M10.4 / OUTLINE-M10 §3.4）。
 *
 * 职责边界：
 * - 只调 T1 与本地过滤，不写任何 store、不落 Dexie —— 方向批次是视图态（H6）。
 * - 顶层 12 个方向走 lib/demo.ts 的 36 学科池轮换（零 token），本文件只管**子方向层**。
 *
 * 规则落码（每条对应 OUTLINE 原句）：
 * 1. 首批：excludeLabels 为空 → 与施工前行为完全一致（不传 previous、不重试）。
 * 2. 换一批（H5 同款）：excludeLabels = 本层历史全部 label，refreshIndex = 第几批；
 *    新批与上一批 raw 交集 ≥ REFRESH_OVERLAP_THRESHOLD(3) → 把上一批 label 并入 exclude
 *    再生成一次（第二次必须 bypassCache，否则同键命中第一次的缓存）。
 * 3. 重试只一次（与 candidateEngine 口径一致），重试后不论 raw 如何都接收；
 *    可见批恒与历史 disjoint 由本地过滤兜底，不依赖模型自觉。
 * 4. 本地过滤后不足 MIN_SUB_DIRECTIONS(6) → exhausted=true（真实分支被看遍），
 *    返回诚实 leaf，**不硬抛 LlmError**（避免候选页那种死路，参照 validateT5 的 MAJOR-4 教训）。
 * 5. 交集判定用 raw（过滤前）label —— 与 candidateEngine 同因：过滤后恒 disjoint，校验会失效。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { labelsOverlap } from '@/services/candidateEngine';
import { llmGateway } from '@/services/llm';
import type { LlmGateway, T1Output } from '@/services/llm';

/** 契约下限：非 leaf 时子方向须 6–10 个（contracts.ts zT1Output）。 */
const MIN_SUB_DIRECTIONS = 6;

/** H5：新批与上一批 label 交集达到该值，视为「没有整批换」（与 candidateEngine 同值）。 */
const REFRESH_OVERLAP_THRESHOLD = 3;

/** 一次「换一批」的结果。exhausted 是本地判定，与模型返回的 leaf 区分开。 */
export interface SubDirectionBatch {
  /** 本地过滤后的结果；exhausted 时为 {subDirections:[], leaf:true}。 */
  output: T1Output;
  /** 是否触发过「交集过大再换一次」。 */
  regenerated: boolean;
  /** 真实分支已看遍（本地判定，不是模型说的 leaf）→ UI 显示「看回上一批」。 */
  exhausted: boolean;
  /** 本批 label，供下一轮 exclude。 */
  shownLabels: string[];
}

export interface SubDirectionParams {
  direction: string;
  depth: number;
  maxDepth: number;
  /** 第几批（0=首批）；同时进 T1 输入与缓存键。 */
  refreshIndex: number;
  /** 本层历史全部 label（首批传空数组）。 */
  excludeLabels: readonly string[];
  /** 上一批 label（首批不传）：用于 H5 交集判定与重试排除。 */
  previousLabels?: readonly string[];
  /** 组件卸载/切方向时 abort，避免旧批覆盖新批。 */
  signal?: AbortSignal;
}

export interface SubDirectionEngineOptions {
  /** 注入网关（测试用）；缺省用全局 llmGateway。 */
  gateway?: LlmGateway;
}

export async function generateSubDirections(
  params: SubDirectionParams,
  options: SubDirectionEngineOptions = {},
): Promise<SubDirectionBatch> {
  const gateway = options.gateway ?? llmGateway;
  const { direction, depth, maxDepth, refreshIndex, excludeLabels, previousLabels, signal } = params;

  const run = async (exclude: readonly string[], bypass: boolean): Promise<T1Output> =>
    (
      await gateway.run(
        'T1',
        { direction, depth, maxDepth, excludeLabels: [...exclude], refreshIndex },
        { signal, bypassCache: bypass },
      )
    ).output;

  const first = await run(excludeLabels, false);
  // 模型说「这个方向本来就没有更细分支」→ 原样透传（UI 走「已到合适粒度」），不是 exhausted。
  if (first.leaf) return { output: first, regenerated: false, exhausted: false, shownLabels: [] };

  const needRetry =
    previousLabels !== undefined && labelsOverlap(first.subDirections.map((sub) => sub.label), previousLabels, REFRESH_OVERLAP_THRESHOLD);

  let raw = first;
  let regenerated = false;
  if (needRetry) {
    // 第二次必须 bypassCache：否则 (direction,depth,maxDepth,r,x) 键相同会命中第一次的缓存
    raw = await run([...excludeLabels, ...previousLabels], true);
    regenerated = true;
    if (raw.leaf) return { output: raw, regenerated, exhausted: false, shownLabels: [] };
  }

  // 本地过滤兜底（镜像 candidateEngine：可见批恒与历史 disjoint，不依赖模型自觉）
  const banned = new Set([...excludeLabels, ...(previousLabels ?? [])].map((label) => canonicalKeyOf(label)));
  const passed = raw.subDirections.filter((sub) => !banned.has(canonicalKeyOf(sub.label))).slice(0, 10);
  if (passed.length < MIN_SUB_DIRECTIONS) {
    return { output: { subDirections: [], leaf: true }, regenerated, exhausted: true, shownLabels: [] };
  }
  return {
    output: { subDirections: passed, leaf: false },
    regenerated,
    exhausted: false,
    shownLabels: passed.map((sub) => sub.label),
  };
}

/**
 * R 快捷键判定（入口第一步）：子方向层换批，顶层则换顶层批次。
 * 输入框 / textarea / contentEditable 里打字时不响应（否则自定义方向里打 r 会换批）。
 * 只在 step 1 生效；返回 null 表示这次按键与本功能无关。
 */
export function entryRefreshShortcut(input: {
  key: string;
  step: 1 | 2;
  hasDirection: boolean;
  typing: boolean;
}): 'top' | 'sub' | null {
  if (input.typing) return null;
  if (input.step !== 1) return null;
  if (input.key !== 'r' && input.key !== 'R') return null;
  return input.hasDirection ? 'sub' : 'top';
}
