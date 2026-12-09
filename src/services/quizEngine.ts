/**
 * 自适应小测量引擎（OUTLINE §6.1，M1）。
 *
 * 职责：把「方向 + 入口路径（自述/直选）」变成一条逐题推进的测量会话，
 * 结束时产出 BoundaryReport。规则全部按 §6.1 落码，Elo 部分见 src/services/elo.ts。
 *
 * 设计取舍：
 * - 引擎不直接读写 store、不碰 UI；题库经 LLM 网关（T3）动态生成，简答判分走 T4。
 * - 纯规则（难度升降 / 概念判定 / 边界收敛）导出为纯函数，单测不依赖网关。
 * - 概念节点的解析可注入（resolveConceptNode）；默认建壳节点，UI 可注入「已存在则复用」。
 * - 证据落库（cognitionStore）由调用方通过 onAnswer 回调完成，引擎只上报事件。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { newId } from '@/lib/id';
import { createConceptNode } from '@/types/factories';
import type {
  BoundaryConcept,
  BoundaryReport,
  ConceptNode,
  EntryPath,
  ExtractedClaim,
  Mastery,
  QuizDifficulty,
  QuizItem,
  QuizSession,
  QuizVerdict,
} from '@/types';
import {
  ELO_INITIAL_THETA,
  conceptConfidence,
  initialConceptTheta,
  ratingOfLevel,
  scoreOfVerdict,
  suggestedDifficulty,
  updateConceptTheta,
  updateUserTheta,
} from './elo';

/* ------------------------------ 常量与类型 ------------------------------ */

/** 出报告的最低答题数；不足 3 题不出报告（M1 验收「提前结束 <3 题不出报告」）。 */
export const MIN_REPORT_QUESTIONS = 3;
/** 主动提前结束且题数不足该值时，报告标 lowConfidence（样本不足）。 */
export const LOW_CONFIDENCE_QUESTIONS = 5;
/** 起始难度档（§6.1：自述/直选都从 d2 开始）。 */
export const INITIAL_DIFFICULTY: QuizDifficulty = 2;
/** 边界收敛需要观察的最近题数。 */
export const CONVERGENCE_WINDOW = 4;
/** 难度档上界/下界。 */
export const MIN_DIFFICULTY: QuizDifficulty = 1;
export const MAX_DIFFICULTY: QuizDifficulty = 5;

/** 单个概念的测量状态（运行时状态，不进导出 schema）。 */
export interface ConceptMeasurement {
  canonicalKey: string;
  label: string;
  nodeId: string;
  /** Elo θ_c。 */
  theta: number;
  mastery: Mastery;
  attempts: number;
  wrongCount: number;
  /** d≥3 的连对计数（连对 2 题 → understood）。 */
  highCorrectStreak: number;
  /** confused / understood 之后不再考该概念。 */
  stopped: boolean;
  lastDifficulty?: QuizDifficulty;
}

export type QuizStopReason = 'max-questions' | 'converged' | 'exhausted';
/** 'empty'：一题未答就结束（提前退出且无报告）；'user-ended'：主动结束。 */
export type QuizFinishReason = QuizStopReason | 'user-ended' | 'empty';

export interface QuizStopInfo {
  stop: boolean;
  reason?: QuizStopReason;
}

export interface AnswerOutcome {
  item: QuizItem;
  verdict: QuizVerdict;
  /** 判分置信度：mcq/true-false 为 1，简答取 T4 输出。 */
  confidence: number;
  feedback: string;
  concept: ConceptMeasurement;
  thetaUser: number;
  /** 答完这题后是否应结束。 */
  stop: QuizStopInfo;
}

export interface FinishResult {
  session: QuizSession;
  /** 答题数 <3 时为 undefined（不出报告）。 */
  report?: BoundaryReport;
  reason: QuizFinishReason;
}

/** onAnswer 回调：供调用方写 cognitionStore 证据（M3 genealogyEngine 复用）。 */
export interface QuizAnswerEvent {
  item: QuizItem;
  verdict: QuizVerdict;
  concept: ConceptMeasurement;
  thetaUser: number;
  at: number;
}

/** 只依赖网关的 run，避免把整个 gateway 实例（含 settings/store）拖进引擎测试。 */
export interface QuizLlm {
  run: (
    task: 'T3' | 'T4',
    input: unknown,
    options?: { signal?: AbortSignal; bypassCache?: boolean },
  ) => Promise<{ output: unknown }>;
}

export interface QuizEngineDeps {
  llm: QuizLlm;
  /** 默认 8，夹在 3–20（设置项 quizMaxQuestions）。 */
  maxQuestions?: number;
  now?: () => number;
  /** 概念键 → 节点 id。默认建壳节点并记录在 newNodes。 */
  resolveConceptNode?: (input: { canonicalKey: string; label: string }) => string;
  onAnswer?: (event: QuizAnswerEvent) => void;
}

export interface StartQuizOptions {
  direction: string;
  entryPath: EntryPath;
  /** 方向对应的节点 id（入口页已建；用于报告兜底建议与 session）。 */
  directionNodeId: string;
  /** 自述路径：用户确认后的概念断言；直选路径省略。 */
  claims?: ExtractedClaim[];
}

interface ResolvedDeps extends QuizEngineDeps {
  maxQuestions: number;
  now: () => number;
}

export class QuizEngineError extends Error {
  readonly code: 'finished' | 'no-pending-item' | 'no-target-concept' | 'busy' | 'stopped';

  constructor(code: QuizEngineError['code'], message: string) {
    super(message);
    this.name = 'QuizEngineError';
    this.code = code;
  }
}

/* -------------------------------- 纯规则 -------------------------------- */

/** 难度阶梯：答对 +1（封顶 5）；半对/答错 −1（保底 1）。 */
export function nextDifficulty(
  current: QuizDifficulty,
  verdict: QuizVerdict | undefined,
): QuizDifficulty {
  if (verdict === undefined) return current;
  if (verdict === 'correct') {
    return Math.min(MAX_DIFFICULTY, current + 1) as QuizDifficulty;
  }
  return Math.max(MIN_DIFFICULTY, current - 1) as QuizDifficulty;
}

/**
 * 概念级判定（§6.1 第 3 条）：
 * - d≥3 连对 2 题 → understood（停止再考）；
 * - d≤2 答错 → blurry；
 * - 同概念错 2 次 → confused（停止再考）；
 * - partial 按答错处理难度，但概念只标 blurry、不计入错次（不会变 confused）。
 */
export function applyConceptVerdict(
  measurement: ConceptMeasurement,
  itemDifficulty: QuizDifficulty,
  verdict: QuizVerdict,
): ConceptMeasurement {
  const next: ConceptMeasurement = { ...measurement, attempts: measurement.attempts + 1, lastDifficulty: itemDifficulty };
  if (verdict === 'correct') {
    next.highCorrectStreak = itemDifficulty >= 3 ? measurement.highCorrectStreak + 1 : 0;
    if (next.highCorrectStreak >= 2) {
      next.mastery = 'understood';
      next.stopped = true;
    }
    return next;
  }
  next.highCorrectStreak = 0;
  if (verdict === 'partial') {
    if (next.mastery === 'unknown') next.mastery = 'blurry';
    return next;
  }
  next.wrongCount = measurement.wrongCount + 1;
  if (itemDifficulty <= 2 && next.mastery !== 'confused') next.mastery = 'blurry';
  if (next.wrongCount >= 2) {
    next.mastery = 'confused';
    next.stopped = true;
  }
  return next;
}

export interface ConvergenceSample {
  difficulty: QuizDifficulty;
  verdict: QuizVerdict;
}

/**
 * 边界收敛（§6.1 第 4 条）：最近 4 题落在 ±1 难度带内、且对错严格交替，
 * 说明边界已稳定，不必再问。
 */
export function isBoundaryConverged(samples: readonly ConvergenceSample[]): boolean {
  if (samples.length < CONVERGENCE_WINDOW) return false;
  const window = samples.slice(-CONVERGENCE_WINDOW);
  const difficulties = window.map((sample) => sample.difficulty);
  const span = Math.max(...difficulties) - Math.min(...difficulties);
  if (span > 1) return false;
  const hits = window.map((sample) => sample.verdict === 'correct');
  if (!hits.includes(true) || !hits.includes(false)) return false;
  for (let i = 1; i < hits.length; i += 1) {
    if (hits[i] === hits[i - 1]) return false;
  }
  return true;
}

/** 多选题/判断题的本地判分（简答题走 T4）。 */
/** 判断题答案/选项文案 → 布尔；无法识别返回 undefined。 */
export function parseTruthValue(value: string): boolean | undefined {
  const key = canonicalKeyOf(value);
  if (key === 'true' || key === '正确' || key === '对' || key === '是' || key === 'yes' || key === 'y' || key === 't') {
    return true;
  }
  if (key === 'false' || key === '错误' || key === '错' || key === '否' || key === 'no' || key === 'n' || key === 'f') {
    return false;
  }
  return undefined;
}

/**
 * 选择题/判断题本地判分。
 * true-false 的 answer 存 'true'/'false'，但 UI 提交的是选项文案（'正确'/'错误'），
 * 必须先映射成布尔再比，否则永远判错。
 */
export function gradeChoiceItem(item: QuizItem, userAnswer: string): QuizVerdict {
  if (item.type === 'true-false') {
    const expected = item.answer === 'true';
    const optionIndex = item.options?.findIndex((option) => canonicalKeyOf(option) === canonicalKeyOf(userAnswer)) ?? -1;
    const actual =
      parseTruthValue(userAnswer) ?? (optionIndex === 0 ? true : optionIndex === 1 ? false : undefined);
    return actual !== undefined && actual === expected ? 'correct' : 'wrong';
  }
  const expected = canonicalKeyOf(item.answer);
  const actual = canonicalKeyOf(userAnswer);
  return expected.length > 0 && expected === actual ? 'correct' : 'wrong';
}

/** 取消/超时不应被降级吞掉：用户中止就要中止，不能悄悄换成自评题。 */
function isAbortFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'aborted' || code === 'timeout';
}

/* -------------------------------- 引擎主体 -------------------------------- */

export class QuizEngine {
  private readonly deps: ResolvedDeps;
  private session: QuizSession;
  private readonly concepts = new Map<string, ConceptMeasurement>();
  private readonly queue: string[] = [];
  private readonly nodes: ConceptNode[] = [];
  private directionKey: string;
  private directionNodeId: string;
  private direction: string;
  private theta: number = ELO_INITIAL_THETA;
  private difficulty: QuizDifficulty = INITIAL_DIFFICULTY;
  private currentConceptKey?: string;
  private pending?: QuizItem;
  private finished = false;
  /** 出题请求在途：防止连点「下一题」重复烧 T3、留下孤儿题。 */
  private generating = false;
  /** 作答请求在途：防止双击双记 θ / wrongCount。 */
  private grading = false;

  constructor(options: StartQuizOptions, deps: QuizEngineDeps) {
    this.deps = {
      ...deps,
      maxQuestions: Math.min(20, Math.max(3, deps.maxQuestions ?? 8)),
      now: deps.now ?? (() => Date.now()),
    };
    this.direction = options.direction;
    this.directionNodeId = options.directionNodeId;
    this.directionKey = canonicalKeyOf(options.direction);
    this.session = {
      id: newId('quiz'),
      entryPath: options.entryPath,
      directionNodeId: options.directionNodeId,
      items: [],
      currentDifficulty: INITIAL_DIFFICULTY,
      status: 'active',
    };
    this.seedConcepts(options.claims ?? []);
  }

  /* ------------------------------ 只读快照 ------------------------------ */

  /** 防御性拷贝：调用方拿到的是快照，改它不会污染引擎内部会话（会话对象只在 finish 时定型）。 */
  get quizSession(): QuizSession {
    this.syncRuntime();
    return structuredClone(this.session);
  }

  get thetaUser(): number {
    return this.theta;
  }

  get currentConcept(): ConceptMeasurement | undefined {
    const measurement = this.currentConceptKey === undefined ? undefined : this.concepts.get(this.currentConceptKey);
    return measurement === undefined ? undefined : { ...measurement };
  }

  get currentDifficulty(): QuizDifficulty {
    return this.difficulty;
  }

  get pendingItem(): QuizItem | undefined {
    return this.pending === undefined ? undefined : structuredClone(this.pending);
  }

  get answeredCount(): number {
    return this.session.items.filter((item) => item.result !== undefined).length;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** 引擎为未知概念建的壳节点（注入 resolveConceptNode 时为空）。 */
  get newNodes(): readonly ConceptNode[] {
    return [...this.nodes];
  }

  measurements(): ConceptMeasurement[] {
    return [...this.concepts.values()].map((measurement) => ({ ...measurement }));
  }

  /** 当前应考察的概念键（不发请求，供 UI 显示「正在验证 X」）。 */
  peekNextConceptKey(): string | undefined {
    if (this.currentConceptKey !== undefined) {
      const current = this.concepts.get(this.currentConceptKey);
      if (current !== undefined && !current.stopped) return this.currentConceptKey;
    }
    for (const key of this.queue) {
      const measurement = this.concepts.get(key);
      if (measurement !== undefined && !measurement.stopped) return key;
    }
    return undefined;
  }

  /* ------------------------------ 主流程 ------------------------------ */

  /** 生成下一题（T3）。会话已结束或概念耗尽时抛 QuizEngineError。 */
  /**
   * 生成下一题（T3）。
   * - 已结束 / 已满足停止条件 → 抛 stopped，调用方应走 finish()；
   * - 已有一题待答 → 直接返回（幂等，连点不重复烧 token）；
   * - T3 失败（网络/校验）→ 降级为自评题继续测量（§11.3）；只有取消/超时向上抛。
   */
  async next(): Promise<QuizItem> {
    if (this.finished) throw new QuizEngineError('finished', '测量会话已结束，不能继续出题');
    if (this.pending !== undefined) return this.pending;
    if (this.generating) throw new QuizEngineError('busy', '上一道题还在生成中');
    if (this.grading) throw new QuizEngineError('busy', '上一题还在判分中');

    const stop = this.shouldStop();
    if (stop.stop) {
      throw new QuizEngineError(
        'stopped',
        '测量已达到停止条件（' + (stop.reason ?? 'unknown') + '），请结束并生成边界报告',
      );
    }
    const conceptKey = this.peekNextConceptKey();
    if (conceptKey === undefined) {
      throw new QuizEngineError('no-target-concept', '没有可继续考察的概念');
    }
    this.currentConceptKey = conceptKey;
    const concept = this.requireConcept(conceptKey);

    this.generating = true;
    try {
      let raw: QuizItem;
      try {
        const result = await this.deps.llm.run('T3', {
          direction: this.direction,
          targetConcept: concept.canonicalKey,
          difficulty: this.difficulty,
          // θ_user 换算的参考档（§6.1 ③）：与本题难度分开传，模型才知道用户整体水平
          ability: suggestedDifficulty(this.theta),
          history: this.session.items.map((item) => ({
            id: item.id,
            difficulty: item.difficulty,
            type: item.type,
            ...(item.result === undefined ? {} : { verdict: item.result.verdict, answer: item.result.userAnswer }),
          })),
          // 已考/已停止的概念不得再作为目标；本次 targetConcept 本身除外（prompt 已写明）
          testedConcepts: [...this.concepts.values()]
            .filter((measurement) => measurement.canonicalKey !== concept.canonicalKey)
            .filter((measurement) => measurement.attempts > 0 || measurement.stopped)
            .map((measurement) => measurement.canonicalKey),
        });
        raw = result.output as QuizItem;
      } catch (error) {
        if (isAbortFailure(error)) throw error;
        // 降级：题库暂时不可用时用自评题把测量推下去，不让用户卡死
        raw = this.buildDegradedItem(concept);
      }

      // 题目归属与难度由引擎裁定：T3 返回不一致时以引擎目标为准（保证阶梯与概念记账可信）。
      const item: QuizItem = {
        ...raw,
        difficulty: this.difficulty,
        targetCanonicalKey: concept.canonicalKey,
      };
      this.session.items.push(item);
      this.pending = item;
      return item;
    } finally {
      this.generating = false;
    }
  }

  /** 作答当前题：本地判分（选择/判断）或 T4 判分（简答），随后更新概念与 θ。 */
  async answer(userAnswer: string): Promise<AnswerOutcome> {
    if (this.finished) throw new QuizEngineError('finished', '测量会话已结束，不能再作答');
    if (this.grading) throw new QuizEngineError('busy', '上一题还在判分中');
    const item = this.pending;
    if (item === undefined) throw new QuizEngineError('no-pending-item', '当前没有待作答的题目');

    // 先摘下 pending 再 await：双击时第二下会命中 grading 守卫，不会重复计 θ / wrongCount
    this.pending = undefined;
    this.grading = true;
    let graded: { verdict: QuizVerdict; confidence: number; feedback: string };
    try {
      graded = await this.grade(item, userAnswer);
    } catch (error) {
      // 判分失败（网络/超时）不丢题：恢复待答状态，允许用户重试
      this.pending = item;
      throw error;
    } finally {
      this.grading = false;
    }
    return this.settle(item, graded, userAnswer, 'answer');
  }

  /** 用户点「不会」（m01747）：不判分，按答错记证据但 kind=dont-know，错点汇报单列。 */
  async dontKnow(): Promise<AnswerOutcome> {
    if (this.finished) throw new QuizEngineError('finished', '测量会话已结束，不能再作答');
    if (this.grading) throw new QuizEngineError('busy', '上一题还在判分中');
    const item = this.pending;
    if (item === undefined) throw new QuizEngineError('no-pending-item', '当前没有待作答的题目');
    this.pending = undefined;
    return this.settle(
      item,
      { verdict: 'wrong', confidence: 1, feedback: '已记为「不会」：这关先标记欠缺，报告里会单列错点。' },
      '不会',
      'dont-know',
    );
  }

  /** 用户点「跳过」（m01747）：不记分、不降置信、不计入已答；难度与概念不变，直接换下一题。 */
  skip(): QuizStopInfo {
    if (this.finished) throw new QuizEngineError('finished', '测量会话已结束，不能跳过');
    const item = this.pending;
    if (item === undefined) throw new QuizEngineError('no-pending-item', '当前没有待作答的题目');
    item.skipped = true;
    this.pending = undefined;
    return this.shouldStop();
  }

  /** 判分后的统一结算：θ / 概念判定 / 难度阶梯 / 前置转向 / 停止条件 / 证据回调。 */
  private settle(
    item: QuizItem,
    graded: { verdict: QuizVerdict; confidence: number; feedback: string },
    userAnswer: string,
    kind: 'answer' | 'dont-know',
  ): AnswerOutcome {
    const result = {
      verdict: graded.verdict,
      userAnswer,
      confidence: graded.confidence,
      kind,
    };
    item.result = result;

    const concept = this.requireConcept(item.targetCanonicalKey);
    const thetaBefore = this.theta;
    // 每题难度档的 Elo 起始分（题目池未启用，不持久化 item rating）
    const itemRating = ratingOfLevel(item.difficulty);
    const score = scoreOfVerdict(graded.verdict);

    this.theta = updateUserTheta(thetaBefore, itemRating, score);

    const updated = applyConceptVerdict(concept, item.difficulty, graded.verdict);
    updated.theta = updateConceptTheta(concept.theta, itemRating, score);
    this.concepts.set(concept.canonicalKey, updated);

    this.difficulty = nextDifficulty(item.difficulty, graded.verdict);
    this.session.currentDifficulty = this.difficulty;

    // 答错/半对 → 下一题转向前置概念（§6.1）；无真实前置则留在原概念。
    if (graded.verdict !== 'correct' && item.prerequisiteKey !== undefined) {
      const pivot = this.ensureConcept(canonicalKeyOf(item.prerequisiteKey), item.prerequisiteKey);
      if (!pivot.stopped) this.currentConceptKey = pivot.canonicalKey;
    } else if (updated.stopped) {
      this.currentConceptKey = undefined;
    }

    const stop = this.shouldStop();
    this.deps.onAnswer?.({
      item,
      verdict: graded.verdict,
      concept: updated,
      thetaUser: this.theta,
      at: this.deps.now(),
    });
    return {
      item,
      verdict: graded.verdict,
      confidence: graded.confidence,
      feedback: graded.feedback,
      concept: updated,
      thetaUser: this.theta,
      stop,
    };
  }


  /** 从持久化会话续测（m01751）：恢复概念记账/队列/θ/难度/待答题；已答证据不重发。 */
  static resume(session: QuizSession, deps: QuizEngineDeps): QuizEngine {
    const runtime = session.runtime;
    if (runtime === undefined) throw new QuizEngineError('stopped', '会话缺少续测快照，无法恢复');
    const engine = new QuizEngine(
      { direction: runtime.direction, directionNodeId: session.directionNodeId, entryPath: session.entryPath },
      deps,
    );
    engine.session = structuredClone(session);
    engine.direction = runtime.direction;
    engine.directionKey = runtime.directionKey;
    engine.directionNodeId = session.directionNodeId;
    engine.concepts.clear();
    for (const concept of runtime.concepts) engine.concepts.set(concept.canonicalKey, { ...concept });
    engine.queue.length = 0;
    engine.queue.push(...runtime.queue);
    engine.theta = runtime.theta;
    engine.difficulty = runtime.difficulty;
    engine.currentConceptKey = runtime.currentConceptKey;
    engine.finished = session.status !== 'active';
    const last = engine.session.items[engine.session.items.length - 1];
    engine.pending = last !== undefined && last.result === undefined && last.skipped !== true ? last : undefined;
    return engine;
  }

  /** 把运行时快照写进会话对象，随 autoSave 落盘（中途离开再回来能续测）。 */
  private syncRuntime(): void {
    this.session.runtime = {
      direction: this.direction,
      directionKey: this.directionKey,
      concepts: [...this.concepts.values()].map((concept) => ({ ...concept })),
      queue: [...this.queue],
      theta: this.theta,
      difficulty: this.difficulty,
      ...(this.currentConceptKey === undefined ? {} : { currentConceptKey: this.currentConceptKey }),
    };
    this.session.currentDifficulty = this.difficulty;
  }

  /** 停止条件（§6.1 第 4 条 + 概念耗尽）。 */
  shouldStop(): QuizStopInfo {
    if (this.answeredCount >= this.deps.maxQuestions) {
      return { stop: true, reason: 'max-questions' };
    }
    const samples = this.session.items
      .filter((item) => item.result !== undefined)
      .map((item) => ({ difficulty: item.difficulty, verdict: item.result!.verdict }));
    if (isBoundaryConverged(samples)) return { stop: true, reason: 'converged' };
    if (this.peekNextConceptKey() === undefined) return { stop: true, reason: 'exhausted' };
    return { stop: false };
  }

  /** 结束会话并产出报告；<3 题不出报告（session.status='abandoned'）。 */
  finish(options: { userEnded?: boolean } = {}): FinishResult {
    const answered = this.answeredCount;
    const userEnded = options.userEnded === true;
    const stopReason = this.shouldStop().reason;
    // 一题未答就结束：'exhausted' 会误导（并非概念耗尽），单独标 empty
    const reason: QuizFinishReason = userEnded
      ? 'user-ended'
      : answered === 0
        ? 'empty'
        : (stopReason ?? 'exhausted');
    this.finished = true;
    this.pending = undefined;
    this.session.status = answered >= MIN_REPORT_QUESTIONS ? 'finished' : 'abandoned';
    if (answered < MIN_REPORT_QUESTIONS) {
      return { session: this.session, reason };
    }
    const lowConfidence = userEnded && answered < LOW_CONFIDENCE_QUESTIONS;
    const report = this.buildReport(lowConfidence);
    this.session.boundary = report;
    return { session: this.session, report, reason };
  }

  /* ------------------------------ 内部实现 ------------------------------ */

  private seedConcepts(claims: ExtractedClaim[]): void {
    const claimed = new Set<string>();
    for (const claim of claims) {
      const key = canonicalKeyOf(claim.label);
      if (claimed.has(key)) continue; // 同一概念多条断言只取第一条（T2 已去重，这里兜底）
      claimed.add(key);
      const concept = this.ensureConcept(key, claim.label);
      concept.theta = initialConceptTheta(claim.claim);
      // 自述路径只验证 knows/fuzzy；confused/missing 不考（§6.1）。
      if (claim.claim === 'knows' || claim.claim === 'fuzzy') {
        if (claim.claim === 'knows') this.queue.unshift(key);
        else this.queue.push(key);
      }
    }
    this.ensureConcept(this.directionKey, this.direction);
    // §6.1：仅直选路径把基准方向本身入队应考；自述路径只验证自述声明的 knows/fuzzy（审计 MAJOR-5）
    if (this.session.entryPath === 'direct' && !claimed.has(this.directionKey)) this.queue.push(this.directionKey);
  }

  private ensureConcept(canonicalKey: string, label: string): ConceptMeasurement {
    const existing = this.concepts.get(canonicalKey);
    if (existing !== undefined) return existing;
    const nodeId = this.deps.resolveConceptNode?.({ canonicalKey, label }) ?? this.createShellNode(canonicalKey, label);
    const measurement: ConceptMeasurement = {
      canonicalKey,
      label,
      nodeId,
      theta: initialConceptTheta(),
      mastery: 'unknown',
      attempts: 0,
      wrongCount: 0,
      highCorrectStreak: 0,
      stopped: false,
    };
    this.concepts.set(canonicalKey, measurement);
    return measurement;
  }

  private requireConcept(key: string): ConceptMeasurement {
    const measurement = this.concepts.get(key);
    if (measurement === undefined) {
      throw new QuizEngineError('no-target-concept', '目标概念未初始化：' + key);
    }
    return measurement;
  }

  private createShellNode(canonicalKey: string, label: string): string {
    const node = createConceptNode({ label, kind: 'keyword', granularity: 1, canonicalKey });
    this.nodes.push(node);
    return node.id;
  }

  private async grade(
    item: QuizItem,
    userAnswer: string,
  ): Promise<{ verdict: QuizVerdict; confidence: number; feedback: string }> {
    if (item.type !== 'short') {
      return {
        verdict: gradeChoiceItem(item, userAnswer),
        confidence: 1,
        feedback: item.explanation,
      };
    }
    const graded = await this.deps.llm.run('T4', {
      question: item.prompt,
      referenceAnswer: item.answer,
      userAnswer,
    });
    const output = graded.output as { verdict: QuizVerdict; confidence: number; feedback: string };
    return { verdict: output.verdict, confidence: output.confidence, feedback: output.feedback };
  }

  /**
   * T3 失败时的降级题（§11.3）：不依赖模型的自评题，让测量能继续走完。
   * 题干明确标注「题库生成暂时失败」，避免用户误以为是真题目；判分按自评结果保守处理。
   */
  private buildDegradedItem(concept: ConceptMeasurement): QuizItem {
    const canExplain = '能讲清它是什么、和什么容易混';
    return {
      id: newId('q'),
      difficulty: this.difficulty,
      type: 'mcq',
      targetCanonicalKey: concept.canonicalKey,
      prompt: '（题库生成暂时失败，本题改为自评）关于「' + concept.label + '」，最接近你当前情况的是？',
      options: [canExplain, '听过，但讲不清关键点', '没听过或完全不熟'],
      answer: canExplain,
      explanation: '题库暂时不可用，改用自评题继续测量；该题只作保守参考。',
      degraded: true,
    };
  }

  private buildReport(lowConfidence: boolean): BoundaryReport {
    const measured = [...this.concepts.values()].filter((measurement) => measurement.attempts > 0);
    const perConcept: BoundaryConcept[] = measured
      .map((measurement) => ({
        canonicalKey: measurement.canonicalKey,
        mastery: measurement.mastery,
        confidence: Number(conceptConfidence(measurement.theta).toFixed(4)),
      }))
      .sort((a, b) => a.confidence - b.confidence);

    const boundary = measured
      .filter((measurement) => measurement.mastery === 'blurry' || measurement.mastery === 'confused')
      .sort((a, b) => conceptConfidence(a.theta) - conceptConfidence(b.theta));
    const suggested = this.pickSuggestedEntries(boundary, measured);
    return {
      perConcept,
      suggestedEntryNodeIds: suggested,
      overallLevel: this.describeLevel(measured, boundary),
      questionsAnswered: this.answeredCount,
      ...(lowConfidence ? { lowConfidence: true } : {}),
    };
  }

  /**
   * 建议入口：优先边界概念（blurry/confused，按置信度升序）→ 其他已测概念 → 已初始化但未考的概念
   * （例如答错转向过、但还没轮到的前置概念）→ 方向节点。
   * 只在「方向节点与唯一概念节点是同一个」这种退化情形才返回 1 个（schema 允许，见 zBoundaryReport）。
   */
  private pickSuggestedEntries(
    boundary: ConceptMeasurement[],
    measured: ConceptMeasurement[],
  ): string[] {
    const ids: string[] = [];
    const push = (id: string | undefined): void => {
      if (id !== undefined && !ids.includes(id)) ids.push(id);
    };
    for (const measurement of boundary) {
      if (ids.length >= 3) break;
      push(measurement.nodeId);
    }
    for (const measurement of measured) {
      if (ids.length >= 3) break;
      push(measurement.nodeId);
    }
    for (const measurement of this.concepts.values()) {
      if (ids.length >= 3) break;
      push(measurement.nodeId);
    }
    push(this.directionNodeId);
    return ids.slice(0, 3);
  }

  private describeLevel(measured: ConceptMeasurement[], boundary: ConceptMeasurement[]): string {
    const understood = measured.filter(
      (measurement) => measurement.mastery === 'understood' || measurement.mastery === 'applied',
    ).length;
    const start = boundary[0]?.label ?? measured[0]?.label ?? this.direction;
    const difficultyHint = suggestedDifficulty(this.theta);
    if (boundary.length > 0) {
      return '在「' + this.direction + '」上（参考难度 d' + difficultyHint + '）：' + understood + ' 个概念已跨过边界，' + boundary.length + ' 个仍在边界附近，建议从「' + start + '」开始补。';
    }
    return '在「' + this.direction + '」上（参考难度 d' + difficultyHint + '）：' + understood + ' 个概念已跨过边界，暂未探测到明显卡点，建议从「' + start + '」继续深入。';
  }
}

/** 便捷入口：按 §6.1 建一个测量会话（起始 d2、自述初始化 θ_c）。 */
export function startQuiz(options: StartQuizOptions, deps: QuizEngineDeps): QuizEngine {
  return new QuizEngine(options, deps);
}
