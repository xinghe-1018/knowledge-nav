/**
 * 测量会话的落地装配（M1）：把 quizEngine / selfReport 接到网关、设置与 cognitionStore。
 *
 * 分工（AGENTS 铁律 2）：本文件只写 cognitionStore（学习记录），绝不碰 viewStore；
 * 视图栈压栈由页面负责。证据优先级（user-mark > quiz > behavior > self-report）在 M3 genealogyEngine 落地，
 * 这里按 §6.4 直接写 quiz / self-report 两类证据，供 M3 复用。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { linkChildToParent } from '@/services/hierarchy';
import { getSettings } from '@/stores/settingsStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { createConceptNode } from '@/types/factories';
import type { ConceptNode, Evidence, ExtractedClaim, QuizSession, SelfReport } from '@/types';
import { DEFAULT_BKT_PARAMS, deriveMasteryByMode, updateBkt } from './bkt';
import { conceptConfidence } from './elo';
import { llmGateway } from './llm';
import {
  QuizEngine,
  startQuiz,
  type QuizAnswerEvent,
  type QuizEngineDeps,
  type QuizLlm,
} from './quizEngine';
import { confirmSelfReport, extractSelfReport, type SelfReportDraft } from './selfReport';
import { initializeFromSelfReport } from './genealogy';
import { findExistingConcept } from './identity';

/** 网关 → 引擎所需的窄接口（只暴露 T2/T3/T4）。 */
export const measurementLlm: QuizLlm & {
  run: (task: 'T2' | 'T3' | 'T4', input: unknown, options?: { signal?: AbortSignal; bypassCache?: boolean }) => Promise<{ output: unknown }>;
} = {
  run: (task, input, options) =>
    llmGateway.run(task, input as never, options) as Promise<{ output: unknown }>,
};

/**
 * 在 cognitionStore 里按 canonicalKey / label / aliases 找节点；没有就建壳节点并入库
 * （懒生成：内容仍由点开时 T6 生成）。
 *
 * M7.3：以前只比 canonicalKey，测量流程拿到的 label 稍一换写法（「大语言模型」vs「LLM」）
 * 就会造出两个孤立节点。现在 canonicalKey 仍是第一道（精确、最便宜），没命中再用
 * 确定性归一（label / aliases）兜一层。测量流程保持**同步**——它建的是方向/子领域节点，
 * 不需要也不该为一次点击挂 3 秒的 T9 判定；异步别名判定在 identity.resolveConceptNodeWithAliases。
 */
export function resolveOrCreateConceptNode(input: { canonicalKey: string; label: string; granularity?: number }): string {
  const store = useCognitionStore.getState();
  for (const node of Object.values(store.nodes)) {
    if (node.canonicalKey === input.canonicalKey) return node.id;
  }
  const existing = findExistingConcept(input.label);
  if (existing !== null && existing.nodeId !== undefined) return existing.nodeId;
  const node: ConceptNode = createConceptNode({
    label: input.label,
    // 粒度 0 = 方向节点（§5 kind 三态）；其余按关键词
    kind: (input.granularity ?? 1) === 0 ? 'direction' : 'keyword',
    granularity: input.granularity ?? 1,
    canonicalKey: input.canonicalKey,
    model: getSettings().mockMode ? 'mock' : getSettings().model,
  });
  store.upsertNode(node);
  return node.id;
}

function appendEvidence(nodeId: string, evidence: Evidence): void {
  useCognitionStore.getState().appendEvidence(nodeId, evidence);
}

/**
 * quiz 答题事件 → cognitionStore 证据（§6.4：quiz 是强证据，写 mastery + 置信度 + θ_c）。
 *
 * confidenceMode（§16.2 / §12 M5）：
 * - elo（默认）：沿用测量引擎算好的 mastery/置信度，θ_c 一并落库；
 * - bkt：用本概念已有的 confidence 当先验做 BKT 更新，再换算五档 mastery。
 *   半对（partial）按「未掌握」更新——BKT 只有二元观测，宁保守不虚高。
 */
export function recordQuizAnswer(event: QuizAnswerEvent): void {
  const settings = getSettings();
  const delta: Evidence['delta'] = {
    // mastery 为 unknown 时不下发：否则会把已有的 understood / user-mark 降级成 unknown
    ...(event.concept.mastery === 'unknown' ? {} : { mastery: event.concept.mastery }),
    confidence: Number(conceptConfidence(event.concept.theta).toFixed(4)),
    // 概念级 Elo 中间值：跨会话保留，M5 置信度模式切换与 M2 题池都要用
    theta: Number(event.concept.theta.toFixed(2)),
  };
  if (settings.confidenceMode === 'bkt') {
    const state = useCognitionStore.getState().states[event.concept.nodeId];
    const prior = state === undefined || state.confidence <= 0 ? DEFAULT_BKT_PARAMS.pInit : state.confidence;
    const { pKnown } = updateBkt(prior, event.verdict === 'correct');
    const derived = deriveMasteryByMode('bkt', { pKnown });
    delta.mastery = derived.mastery;
    delta.confidence = Number(derived.confidence.toFixed(4));
  }
  // 降级自评题（T3 失败兜底）只作保守参考：标注来源并把置信度封顶 0.6，不当全额强证据（审计 MINOR-8）
  const degraded = event.item.degraded === true;
  if (degraded && delta.confidence !== undefined) {
    delta.confidence = Number(Math.min(delta.confidence, 0.6).toFixed(4));
  }
  appendEvidence(event.concept.nodeId, {
    source: 'quiz',
    at: event.at,
    detail: '小测：' + (event.item.result?.kind === 'dont-know' ? '标记不会' : verdictLabel(event.verdict)) + ' · 难度 ' + String(event.item.difficulty) + (degraded ? '（按自评参考）' : ''),
    delta,
  });
}

function verdictLabel(verdict: 'correct' | 'partial' | 'wrong'): string {
  if (verdict === 'correct') return '答对';
  if (verdict === 'partial') return '部分答对';
  return '答错';
}

/** 给会话打上「是否 mock 生成」标记（真模型模式下不展示 mock 时期的数据）。 */
function withMockFlag(session: QuizSession): QuizSession {
  return getSettings().mockMode === true ? { ...session, mock: true } : session;
}

/** 活跃会话快照入库（write-through）：中途离开再回来能续测（m01751）。 */
export function syncMeasurementSession(engine: QuizEngine): void {
  useCognitionStore.getState().addQuizSession(withMockFlag(engine.quizSession));
}

/** 从持久化的活跃会话续测；缺快照时抛错，调用方回退到新建会话。 */
export function resumeMeasurement(session: QuizSession, overrides: Partial<QuizEngineDeps> = {}): QuizEngine {
  const settings = getSettings();
  return QuizEngine.resume(session, {
    llm: measurementLlm,
    maxQuestions: settings.quizMaxQuestions,
    resolveConceptNode: ({ canonicalKey, label }) => resolveOrCreateConceptNode({ canonicalKey, label }),
    onAnswer: recordQuizAnswer,
    ...overrides,
  });
}

export interface StartMeasurementInput {
  direction: string;
  directionNodeId: string;
  entryPath: 'self-report' | 'direct';
  claims?: ExtractedClaim[];
}

/**
 * 建一个测量会话：起始 d2、自述初始化 θ_c、答题事件自动写证据。
 * maxQuestions 取设置项 quizMaxQuestions；mockMode 由网关内部决定，无需在此判断。
 */
export function startMeasurement(
  input: StartMeasurementInput,
  overrides: Partial<QuizEngineDeps> = {},
): QuizEngine {
  const settings = getSettings();
  return startQuiz(
    {
      direction: input.direction,
      directionNodeId: input.directionNodeId,
      entryPath: input.entryPath,
      ...(input.claims === undefined ? {} : { claims: input.claims }),
    },
    {
      llm: measurementLlm,
      maxQuestions: settings.quizMaxQuestions,
      // 测量里抽出的概念是「这个方向下的概念」，必须挂到方向节点下，否则知识树里全是孤根（§12.am）
      resolveConceptNode: ({ canonicalKey, label }) => {
        const nodeId = resolveOrCreateConceptNode({ canonicalKey, label });
        linkChildToParent(input.directionNodeId, nodeId);
        return nodeId;
      },
      onAnswer: recordQuizAnswer,
      ...overrides,
    },
  );
}

export interface FinishMeasurementResult {
  session: QuizSession;
  report?: ReturnType<QuizEngine['finish']>['report'];
  reason: ReturnType<QuizEngine['finish']>['reason'];
}

/**
 * 结束测量：产出报告 → 会话入库（quizSessions）。
 * <3 题不出报告（§6.1），会话仍以 abandoned 入库，便于追溯。
 *
 * 注意：逐题证据已由 onAnswer → recordQuizAnswer 写入，这里**不再**按报告重写一遍，
 * 否则同一份测量会写两条 quiz 证据（重复计数、复杂度虚高）。
 */
export function finishMeasurement(engine: QuizEngine, options: { userEnded?: boolean } = {}): FinishMeasurementResult {
  const result = engine.finish(options);
  useCognitionStore.getState().addQuizSession(result.session);
  return result;
}

/* --------------------------------- 自述 --------------------------------- */

/** 自述抽取（T2 + 本地 quote 校验），不落库，返回可编辑草稿。 */
export async function runSelfReportExtraction(input: {
  direction: string;
  rawText: string;
  signal?: AbortSignal;
}): Promise<SelfReportDraft> {
  return extractSelfReport(measurementLlm, input);
}

/**
 * 确认自述：校验 → 生成 SelfReport → 落库 + 写 self-report 证据（最弱证据，仅记录不覆盖数值，§6.4）。
 * 同时把 claims 里的概念建成壳节点，便于测量复用同一 nodeId。
 */
export function confirmAndRecordSelfReport(draft: SelfReportDraft): SelfReport {
  const report = confirmSelfReport(draft);
  const store = useCognitionStore.getState();
  store.addSelfReport(report);
  const directionNodeId = ensureDirectionNode(draft.direction);
  for (const claim of report.extracted) {
    const nodeId = resolveOrCreateConceptNode({
      canonicalKey: canonicalKeyOf(claim.label),
      label: claim.label,
    });
    // 自述提取的概念同属这个方向：挂父亲，树里才有层级（§12.am）
    linkChildToParent(directionNodeId, nodeId);
    // 自述初始化落库 mastery/confidence/theta（最弱证据，优先级门控保证不覆盖更强 quiz）（审计 MAJOR-6）
    initializeFromSelfReport(nodeId, claim.claim);
  }
  return report;
}

/**
 * 选一个最值得续测的会话（2026-12-09 续测竞态修复）：
 * 同一方向/入口可能残留多个 active 会话（挂载竞态留下的空会话），必须选进度最多的那个 ——
 * 否则刷新后会续到 0 题的空会话上，界面看起来「进度丢了」。
 * 排序：已答条目数降序 → items 数降序；都没有时返回 undefined（调用方新开一轮）。
 */
export function pickResumableSession(
  sessions: Record<string, QuizSession>,
  directionNodeId: string,
  entryPath: QuizSession['entryPath'],
): QuizSession | undefined {
  const answeredOf = (s: QuizSession): number => s.items.filter((item) => item.result !== undefined).length;
  return Object.values(sessions)
    .filter(
      (s) => s.status === 'active' && s.directionNodeId === directionNodeId && s.entryPath === entryPath && s.runtime !== undefined,
    )
    .sort((a, b) => answeredOf(b) - answeredOf(a) || b.items.length - a.items.length)[0];
}

/** 供页面显示「基准方向节点」：按方向名找/建节点（入口向导用）。 */
export function ensureDirectionNode(direction: string): string {
  return resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf(direction), label: direction, granularity: 0 });
}
