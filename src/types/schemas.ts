import { z } from 'zod';

/**
 * OUTLINE §5 数据模型的唯一来源：先定义 zod schema，再 `z.infer` 出 TypeScript 类型。
 * 原则：LLM 输出、导入文件、运行时数据全部复用同一套 schema（AGENTS.md 铁律 3）。
 */

/* -------------------------------------------------------------------------- */
/* 基础枚举                                                                    */
/* -------------------------------------------------------------------------- */

export const zNodeKind = z.enum(['direction', 'keyword', 'term']);
export const zMastery = z.enum(['unknown', 'blurry', 'understood', 'applied', 'confused']);
export const zExposure = z.enum(['none', 'seen', 'studied']);
export const zConfidence = z.enum(['high', 'medium', 'low']);
export const zEvidenceSource = z.enum(['self-report', 'quiz', 'behavior', 'user-mark', 'correction']);
export const zRelation = z.enum(['subtopic', 'prerequisite', 'related', 'confusable', 'application']);
export const zEdgeType = z.enum(['prerequisite', 'related', 'confusable', 'application', 'parent']);
export const zContentSourceType = z.enum(['textbook', 'docs', 'paper', 'web']);
export const zCandidateDirection = z.enum(['vertical', 'horizontal', 'wildcard']);
export const zViewType = z.enum(['entry', 'onboarding', 'quiz', 'node-content', 'term-detail', 'tree']);
export const zQuizItemType = z.enum(['mcq', 'true-false', 'short']);
export const zQuizVerdict = z.enum(['correct', 'partial', 'wrong']);
export const zClaim = z.enum(['knows', 'fuzzy', 'confused', 'missing']);
export const zEntryPath = z.enum(['self-report', 'direct']);
export const zQuizStatus = z.enum(['active', 'finished', 'abandoned']);
export const zTheme = z.enum(['light', 'dark']);
export const zQuizDifficulty = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export type NodeKind = z.infer<typeof zNodeKind>;
export type Mastery = z.infer<typeof zMastery>;
export type Exposure = z.infer<typeof zExposure>;
export type Confidence = z.infer<typeof zConfidence>;
export type EvidenceSource = z.infer<typeof zEvidenceSource>;
export type Relation = z.infer<typeof zRelation>;
export type EdgeType = z.infer<typeof zEdgeType>;
export type ContentSourceType = z.infer<typeof zContentSourceType>;
export type CandidateDirection = z.infer<typeof zCandidateDirection>;
export type ViewType = z.infer<typeof zViewType>;
export type QuizItemType = z.infer<typeof zQuizItemType>;
export type QuizVerdict = z.infer<typeof zQuizVerdict>;
export type Claim = z.infer<typeof zClaim>;
export type EntryPath = z.infer<typeof zEntryPath>;
export type QuizStatus = z.infer<typeof zQuizStatus>;
export type Theme = z.infer<typeof zTheme>;
export type QuizDifficulty = z.infer<typeof zQuizDifficulty>;
export type QuizRuntime = z.infer<typeof zQuizRuntime>;
export type QuizConceptRuntime = z.infer<typeof zQuizConceptRuntime>;

/* -------------------------------------------------------------------------- */
/* 节点与内容                                                                  */
/* -------------------------------------------------------------------------- */

export const zContentSource = z.object({
  title: z.string().min(1),
  url: z.string().min(1).optional(),
  type: zContentSourceType,
  /** 模型提供的来源一律未核实（OUTLINE §5 / §8）。 */
  verified: z.literal(false),
});
export type ContentSource = z.infer<typeof zContentSource>;

/**
 * 辅助理解的例子（2026-12-09 用户 m07570「每个学习的知识点都加上一个例子」）。
 *
 * 结构化字段而不是塞进正文：界面能固定把它放在正文最前面、统一给图标与标题，
 * 也便于测试断言「每个知识点都有」。可选字段保证老缓存 / 老导出仍能解析
 * （缺失时 nodeContent 会当作过期、重新生成一次补上）。
 */
export const zContentExampleKind = z.enum(['analogy', 'case', 'diagram']);
export type ContentExampleKind = z.infer<typeof zContentExampleKind>;

export const zContentExample = z.object({
  /** analogy=生活类比；case=具体实例；diagram=文字示意（流程/结构）。 */
  kind: zContentExampleKind,
  /** 例子的小标题（≤40 字），例如「把梯度下降想成下山」。 */
  title: z.string().min(1).max(40),
  /** 例子正文，可含 [[term]] 标记；不含 [[kw]]（例子不负责下钻）。 */
  body: z.string().min(1),
  /** 例子契约版本（EXAMPLE_VERSION）：旧版本或缺失 → 视为过期，重生成时补上。 */
  v: z.number().int().nonnegative().optional(),
});
export type ContentExample = z.infer<typeof zContentExample>;

export const zNodeContent = z.object({
  /** 含 [[term:key|文本]] / [[kw:key|文本]] 标记（OUTLINE §7.3）。 */
  markdown: z.string(),
  sources: z.array(zContentSource),
  confidence: zConfidence,
  disputed: z.boolean().optional(),
  /** 辅助理解的例子（m07570）；老内容没有这个字段时保持 undefined。 */
  example: zContentExample.optional(),
  cachedAt: z.number().int().nonnegative(),
  /**
   * 该正文是否由 mock 模式生成（2026-12-08 用户：关掉 mock 后仍看到 mock 专有文案）。
   * 非 mock 模式下遇到 mock 内容一律视为过期，重新生成。
   */
  mock: z.boolean().optional(),
});
export type NodeContent = z.infer<typeof zNodeContent>;

export const zProvenance = z.object({
  model: z.string().min(1),
  promptVersion: z.string().min(1),
  generatedAt: z.number().int().nonnegative(),
});
export type Provenance = z.infer<typeof zProvenance>;

export const zUserFlag = z.object({
  corrected: z.boolean().optional(),
  disputed: z.boolean().optional(),
});
export type UserFlag = z.infer<typeof zUserFlag>;

export const zConceptNode = z.object({
  id: z.string().min(1),
  /** 归一化概念键（OUTLINE §6.6，见 src/lib/canonicalKey.ts）。 */
  canonicalKey: z.string().min(1),
  label: z.string().min(1),
  aliases: z.array(z.string()),
  kind: zNodeKind,
  /** 0=学科方向, 1=一级子领域, 2+= 逐层细化 */
  granularity: z.number().int().min(0),
  summary: z.string().optional(),
  /**
   * 知识点难度 1–5（2026-12-09 m06170：知识树按难易排序、学习时标注难度）。
   * 模型给的（T5 候选 / T6 正文）就存这里；缺失时界面按树深估算，见 services/difficulty.ts。
   */
  difficulty: zQuizDifficulty.optional(),
  /** 懒生成：点击后才写入（OUTLINE §4.2 原则 3）。 */
  content: zNodeContent.optional(),
  parentIds: z.array(z.string()),
  provenance: zProvenance,
  userFlag: zUserFlag.optional(),
});
export type ConceptNode = z.infer<typeof zConceptNode>;

export const zEdge = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  type: zEdgeType,
});
export type Edge = z.infer<typeof zEdge>;

/* -------------------------------------------------------------------------- */
/* 谱系状态与证据                                                              */
/* -------------------------------------------------------------------------- */

export const zEvidenceDelta = z.object({
  mastery: zMastery.optional(),
  confidence: z.number().min(0).max(1).optional(),
  /** 概念级 Elo 能力值更新（§6.1 quiz 证据用）。 */
  theta: z.number().min(-2000).max(2000).optional(),
});
export type EvidenceDelta = z.infer<typeof zEvidenceDelta>;

export const zEvidence = z.object({
  source: zEvidenceSource,
  at: z.number().int().nonnegative(),
  detail: z.string(),
  delta: zEvidenceDelta.optional(),
});
export type Evidence = z.infer<typeof zEvidence>;

export const zUserNodeState = z.object({
  nodeId: z.string().min(1),
  exposure: zExposure,
  mastery: zMastery,
  confidence: z.number().min(0).max(1),
  /**
   * 概念级 Elo 能力值 θ_c（OUTLINE §6.1）：自述初始化 / quiz 更新。
   * 可选：M1 之前的状态没有该字段，缺失时由 confidence 反推（见 services/elo.ts）。
   */
  theta: z.number().min(-2000).max(2000).optional(),
  evidence: z.array(zEvidence),
  visitCount: z.number().int().min(0),
  lastVisitedAt: z.number().int().nonnegative(),
  termOpenedKeys: z.array(z.string()),
});
export type UserNodeState = z.infer<typeof zUserNodeState>;

/* -------------------------------------------------------------------------- */
/* 候选批次                                                                    */
/* -------------------------------------------------------------------------- */

export const zCandidateItem = z.object({
  label: z.string().min(1),
  canonicalKey: z.string().min(1),
  direction: zCandidateDirection,
  relation: zRelation,
  /** 卡片副标题，≤20 字（OUTLINE §5）。 */
  reason: z.string().max(20),
  /** 这个候选概念本身的难度 1–5（T5 输出；点击落成节点时带到节点上）。 */
  difficulty: zQuizDifficulty.optional(),
  /** 命中已有节点时直接复用（OUTLINE §6.2）。 */
  nodeId: z.string().min(1).optional(),
});
export type CandidateItem = z.infer<typeof zCandidateItem>;

export const zCandidateBatch = z.object({
  id: z.string().min(1),
  parentNodeId: z.string().min(1),
  /** 候选张数由 settings.candidateCount 控制（3–8）；schema 不设上限，避免导入旧文件被拒。 */
  items: z.array(zCandidateItem),
  /** 0=首批，刷新递增。 */
  refreshIndex: z.number().int().min(0),
  generatedAt: z.number().int().nonnegative(),
});
export type CandidateBatch = z.infer<typeof zCandidateBatch>;

/* -------------------------------------------------------------------------- */
/* 视图栈                                                                      */
/* -------------------------------------------------------------------------- */

export const zViewStackEntry = z.object({
  viewId: z.string().min(1),
  type: zViewType,
  nodeId: z.string().min(1).optional(),
  termKey: z.string().min(1).optional(),
  /** 该节点当时的候选批次（回退恢复用，OUTLINE §6.3）。 */
  batchId: z.string().min(1).optional(),
  quizSessionId: z.string().min(1).optional(),
  scrollTop: z.number().min(0).optional(),
  enteredAt: z.number().int().nonnegative(),
});
export type ViewStackEntry = z.infer<typeof zViewStackEntry>;

/* -------------------------------------------------------------------------- */
/* 书签（想学清单）                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 书签来源（2026-12-11 用户 m09891「把这几个想学的知识保存起来」）：
 * candidate=右侧候选卡、keyword=正文 [[kw]] 胶囊、node=已有知识点（标题旁收藏）。
 */
export const zBookmarkSource = z.enum(['candidate', 'keyword', 'node']);
export type BookmarkSource = z.infer<typeof zBookmarkSource>;

/** pending=待学；done=已学（打开过该知识点后自动标记，可手动改回）。 */
export const zBookmarkStatus = z.enum(['pending', 'done']);
export type BookmarkStatus = z.infer<typeof zBookmarkStatus>;

/**
 * 一条「想学」书签。
 *
 * 两条硬口径：
 * - H4 懒生成：收藏候选/关键词时**不建 ConceptNode**（nodeId 留空），点开时才落点，
 *   否则知识树会被一堆没学过的壳节点污染；
 * - H6 视图与认知分离：origin* 只是「收藏时你在哪一页」的视图现场快照，
 *   「回到收藏处」只截断/重建视图栈，绝不回滚学习记录。
 */
export const zBookmark = z.object({
  id: z.string().min(1),
  /** 归一化概念键：同一概念从不同页收藏只留一条（去重键）。 */
  canonicalKey: z.string().min(1),
  label: z.string().min(1),
  /** 已落成节点时记下 id；候选/关键词收藏时为空（点开才建）。 */
  nodeId: z.string().min(1).optional(),
  source: zBookmarkSource,
  /** 收藏时正在读的知识点（「回到收藏处」的兜底落点）。 */
  originNodeId: z.string().min(1).optional(),
  /** 收藏时的栈项 viewId：还在栈里就精确截断回去（连滚动位置一起恢复）。 */
  originViewId: z.string().min(1).optional(),
  /** 收藏时那一页的候选批次：候选来源据此懒落点并保住父子关系，回到来源据此恢复同一批。 */
  originBatchId: z.string().min(1).optional(),
  /** 候选理由（≤20 字，与 zCandidateItem.reason 同口径）。 */
  reason: z.string().max(20).optional(),
  relation: zRelation.optional(),
  direction: zCandidateDirection.optional(),
  difficulty: zQuizDifficulty.optional(),
  createdAt: z.number().int().nonnegative(),
  status: zBookmarkStatus,
  doneAt: z.number().int().nonnegative().optional(),
});
export type Bookmark = z.infer<typeof zBookmark>;

/* -------------------------------------------------------------------------- */
/* 测量                                                                        */
/* -------------------------------------------------------------------------- */

export const zQuizResult = z.object({
  verdict: zQuizVerdict,
  userAnswer: z.string(),
  confidence: z.number().min(0).max(1),
  /** answer=正常作答；dont-know=用户点「不会」（按答错记证据，但汇报里单列）。 */
  kind: z.enum(['answer', 'dont-know']).optional(),
});
export type QuizResult = z.infer<typeof zQuizResult>;

/**
 * 题目的纯对象形状：AI SDK 的 generateObject 需要可转 JSON Schema 的 plain object，
 * 所以校验项（题型与选项/答案是否自洽）拆到 zQuizItem 的 refine 里，
 * 生成时用 zQuizItemBase，落库/导入时用 zQuizItem。
 */
export const zQuizItemBase = z.object({
  id: z.string().min(1),
  difficulty: zQuizDifficulty,
  type: zQuizItemType,
  targetCanonicalKey: z.string().min(1),
  prompt: z.string().min(1),
  /** mcq 4 项 / true-false 2 项 / short 不填。 */
  options: z.array(z.string().min(1)).min(2).max(4).optional(),
  answer: z.string().min(1),
  explanation: z.string().min(1),
  /** 答错时下一题转向的前置概念（OUTLINE §6.1）。 */
  prerequisiteKey: z.string().min(1).optional(),
  result: zQuizResult.optional(),
  /** T3 失败降级的自评题标记（§11.3）：证据按保守参考落库，不当全额强证据（审计 MINOR-8）。 */
  degraded: z.boolean().optional(),
  /** 用户点「跳过」：不记分、不降置信、不计入已答（m01747）。 */
  skipped: z.boolean().optional(),
});
export const zQuizItem = zQuizItemBase.superRefine((item, ctx) => {
  if (item.type === 'mcq') {
    if (item.options === undefined || item.options.length !== 4) {
      ctx.addIssue({ code: 'custom', message: 'mcq 题必须有 4 个选项' });
      return;
    }
    if (!item.options.includes(item.answer)) {
      ctx.addIssue({ code: 'custom', message: 'mcq 题的 answer 必须是选项之一' });
    }
    return;
  }
  if (item.type === 'true-false') {
    if (item.options === undefined || item.options.length !== 2) {
      ctx.addIssue({ code: 'custom', message: 'true-false 题必须有 2 个选项' });
    } else if (item.options[0] !== '正确' || item.options[1] !== '错误') {
      // 选项顺序固定，判分才能把 UI 提交的选项文案映射回 true/false（否则永远判错）。
      ctx.addIssue({ code: 'custom', message: "true-false 题的选项必须固定为 ['正确', '错误']" });
    }
    if (item.answer !== 'true' && item.answer !== 'false') {
      ctx.addIssue({ code: 'custom', message: "true-false 题的 answer 只能是 'true' 或 'false'" });
    }
    return;
  }
  if (item.options !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'short 题不应带 options' });
  }
});
export type QuizItem = z.infer<typeof zQuizItem>;

export const zBoundaryConcept = z.object({
  canonicalKey: z.string().min(1),
  mastery: zMastery,
  confidence: z.number().min(0).max(1),
});
export type BoundaryConcept = z.infer<typeof zBoundaryConcept>;

export const zBoundaryReport = z.object({
  perConcept: z.array(zBoundaryConcept),
  /**
   * 建议起点：通常 2–3 个（OUTLINE §6.1）。
   * 退化情形允许 1 个：只测到「方向本身」这一个概念时，方向节点与概念节点是同一个 nodeId，
   * 与其编造第二个不存在的节点（违反 §6.7 拼造禁令），不如如实只给 1 个。
   */
  suggestedEntryNodeIds: z.array(z.string().min(1)).min(1).max(3),
  /** 一句话描述总体水平。 */
  overallLevel: z.string(),
  questionsAnswered: z.number().int().min(0),
  /** <3 题提前结束时标记。 */
  lowConfidence: z.boolean().optional(),
});
export type BoundaryReport = z.infer<typeof zBoundaryReport>;

/** 中途离开再回来要能续测（m01751）：引擎运行时快照随会话一起持久化。 */
export const zQuizConceptRuntime = z.object({
  canonicalKey: z.string().min(1),
  label: z.string().min(1),
  nodeId: z.string().min(1),
  theta: z.number(),
  mastery: zMastery,
  attempts: z.number().int().min(0),
  wrongCount: z.number().int().min(0),
  highCorrectStreak: z.number().int().min(0),
  stopped: z.boolean(),
  lastDifficulty: zQuizDifficulty.optional(),
});
export const zQuizRuntime = z.object({
  direction: z.string().min(1),
  directionKey: z.string().min(1),
  concepts: z.array(zQuizConceptRuntime),
  queue: z.array(z.string().min(1)),
  theta: z.number(),
  difficulty: zQuizDifficulty,
  currentConceptKey: z.string().min(1).optional(),
});
export const zQuizSession = z.object({
  id: z.string().min(1),
  entryPath: zEntryPath,
  directionNodeId: z.string().min(1),
  items: z.array(zQuizItem),
  currentDifficulty: z.number().int().min(1).max(5),
  status: zQuizStatus,
  boundary: zBoundaryReport.optional(),
  /** 活跃会话的续测快照；finished/abandoned 会话可省略。 */
  runtime: zQuizRuntime.optional(),
  /** 该会话是否在 mock 模式下产生（真模型模式下不展示 mock 时期的题目/解析）。 */
  mock: z.boolean().optional(),
});
export type QuizSession = z.infer<typeof zQuizSession>;

/* -------------------------------------------------------------------------- */
/* 自述                                                                        */
/* -------------------------------------------------------------------------- */

export const zExtractedClaim = z.object({
  canonicalKey: z.string().min(1),
  label: z.string().min(1),
  claim: zClaim,
  /** 必须是自述原文子串（OUTLINE §7.2 T2）。 */
  quote: z.string().min(1),
});
export type ExtractedClaim = z.infer<typeof zExtractedClaim>;

export const zSelfReport = z.object({
  rawText: z.string(),
  extracted: z.array(zExtractedClaim),
  confirmedByUser: z.boolean(),
});
export type SelfReport = z.infer<typeof zSelfReport>;

/* -------------------------------------------------------------------------- */
/* 设置与导出                                                                  */
/* -------------------------------------------------------------------------- */

export const zSettings = z.object({
  /** 厂商预设 id（src/lib/providers.ts）：deepseek 走官方 SDK，其余走 OpenAI 兼容；旧数据缺字段兜底 deepseek。 */
  provider: z.string().min(1).default('deepseek'),
  baseUrl: z.string().min(1),
  apiKey: z.string(),
  model: z.string().min(1),
  /** M0 起可用：无 key 也能跑通全流程（OUTLINE §7.1）。 */
  mockMode: z.boolean(),
  candidateCount: z.number().int().min(3).max(8),
  quizMaxQuestions: z.number().int().min(3).max(20),
  tokenBudget: z.number().int().positive(),
  theme: zTheme,
  /** 方向细分深度上限（OUTLINE §3.2 / §6.7）：1–4，默认 3；到顶即 leaf。 */
  directionMaxDepth: z.number().int().min(1).max(4).default(3),
  /** 掌握概率算法（OUTLINE §6.4 / §12 M5）：默认 Elo；bkt 为 M5 增强。 */
  confidenceMode: z.enum(['elo', 'bkt']).default('elo'),
  /** Elo 用户能力更新系数 K（OUTLINE §6.1：默认 32，设置可调）。 */
  eloK: z.number().int().min(1).max(128).default(32),
  /** Elo 题目难度更新系数 K_item（OUTLINE §6.1：默认 16，设置可调）。 */
  eloKItem: z.number().int().min(1).max(64).default(16),
  /* ---- M9 随身问答助手（OUTLINE-NEXT §4.4 / §6）---- */
  /** 助手厂商（空 = 跟随主设置）。 */
  assistantProvider: z.string().default(''),
  /** 助手 Base URL（空 = 跟随）。 */
  assistantBaseUrl: z.string().default(''),
  /** 助手模型（空 = 跟随）。 */
  assistantModel: z.string().default(''),
  /** 助手单独 key（空 = 跟随；**绝不导出**）。 */
  assistantApiKey: z.string().default(''),
  /** 是否显示右下悬浮球。 */
  showAssistantBall: z.boolean().default(true),
  /* ---- M8.3 检查更新 ---- */
  /** 启动时自动检查更新（默认关，用户开了才查）。 */
  updateAutoCheck: z.boolean().default(false),
  /* ---- M13 定向直达（OUTLINE-M13 §M13.5）---- */
  /** 入口是否显示「定向直达」卡片与「直接学这个方向」按钮（默认开；关掉就只按向导学）。 */
  entryDirectEnabled: z.boolean().default(true),
});
export type Settings = z.infer<typeof zSettings>;

/**
 * 导出文件绝不包含 apiKey（AGENTS.md 铁律 5）。
 * 用 strictObject 显式列字段：即使调用方误把整个 Settings（含 apiKey）传进来也会直接报错，
 * 而不是静默 strip —— 防止「先 JSON.stringify 再 parse」的路径把 key 漏进导出文件。
 */
export const zExportedSettings = z.strictObject({
  /** 厂商预设 id 属于学习设置，可导出（不含 apiKey）；旧导出缺字段兜底 deepseek。 */
  provider: z.string().min(1).default('deepseek'),
  baseUrl: z.string().min(1),
  model: z.string().min(1),
  mockMode: z.boolean(),
  candidateCount: z.number().int().min(3).max(8),
  quizMaxQuestions: z.number().int().min(3).max(20),
  tokenBudget: z.number().int().positive(),
  theme: zTheme,
  directionMaxDepth: z.number().int().min(1).max(4).default(3),
  /** 掌握概率算法（不导出 apiKey，但算法选择属于学习设置，可导出）。 */
  confidenceMode: z.enum(['elo', 'bkt']).default('elo'),
  eloK: z.number().int().min(1).max(128).default(32),
  eloKItem: z.number().int().min(1).max(64).default(16),
  /**
   * M9 助手模型选择（**不含 assistantApiKey**）。
   * 用 optional 而不是 default：导出文件的 checksum 是对「zod 解析后对象」重算的，
   * 给默认值会让旧导出（没有这些键）解析后多出字段 → 校验和必然对不上而被拒（同 bookmarks 的理由）。
   */
  assistantProvider: z.string().optional(),
  assistantBaseUrl: z.string().optional(),
  assistantModel: z.string().optional(),
  showAssistantBall: z.boolean().optional(),
  /** M8.3 启动自动检查更新（同样 optional，理由同上）。 */
  updateAutoCheck: z.boolean().optional(),
  /** M13 入口显示定向直达（optional，理由同上：旧导出没有这个键，给 default 会破坏 checksum）。 */
  entryDirectEnabled: z.boolean().optional(),
});
export type ExportedSettings = z.infer<typeof zExportedSettings>;

/**
 * 随身问答会话（M9，OUTLINE-NEXT §4.5/§7）。status/error 只落 done/error 两种终态，
 * 流式中间态永远不写库（流式期间不写，结束写一次）。
 */
export const zAssistantMessage = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.number().int().nonnegative(),
  /** 这条消息产生时用户所在页面的节点（可空）。 */
  nodeId: z.string().optional(),
  /** 这条消息产生时用户所在路由（可空）。 */
  route: z.string().optional(),
  /** 回答用的模型名（可空；旧数据没有）。 */
  model: z.string().optional(),
  usedContext: z.boolean().optional(),
  disputed: z.boolean().optional(),
  suggestions: z.array(z.string()).optional(),
  /** 只允许终态：done / error（streaming 不落库）。 */
  status: z.enum(['done', 'error']).optional(),
  error: z.string().optional(),
});
export type AssistantMessageRecord = z.infer<typeof zAssistantMessage>;

export const zExportBundle = z.object({
  schemaVersion: z.literal(1),
  appVersion: z.string().min(1),
  exportedAt: z.number().int().nonnegative(),
  /** SHA-256(规范化 JSON，不含 checksum 字段)（OUTLINE §5 / §10）。 */
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
  /** 含 content 缓存（导出即学习记录）。 */
  nodes: z.array(zConceptNode),
  edges: z.array(zEdge),
  states: z.array(zUserNodeState),
  batches: z.array(zCandidateBatch),
  quizSessions: z.array(zQuizSession),
  selfReports: z.array(zSelfReport),
  /** 恢复现场用。 */
  viewStack: z.array(zViewStackEntry),
  /**
   * 设置（m10449 起**不再写进用户导出文件**）：导出只装学习数据——用户画像/自述、节点与正文、边、
   * 掌握状态、候选批、测量记录、书签、视图栈。模型/主题/参数是本机配置，不该跟着数据走。
   * 这里保留 optional 而不是删字段：旧导出文件的 checksum 把 settings 算了进去，删掉会让 zod 解析后
   * 重算的校验和对不上，用户自己的旧备份就再也导不进来。解析后一律忽略它（applyOverwrite 默认不动设置）；
   * 内部「覆盖前备份」仍写这个键，回滚才完整。
   */
  settings: zExportedSettings.optional(),
  /**
   * 随身问答历史（M9）。同样 **optional 而不是 default([])**：旧导出没有这个键，
   * 给默认值会让解析后对象多出空数组，checksum 重算必然对不上（理由同 bookmarks）。
   * 空清单时不写这个键。
   */
  assistant: z.array(zAssistantMessage).optional(),
  /**
   * 想学书签（m09891）。**optional 而不是 default([])**：checksum 是对 zod 解析后的对象重算的，
   * 若给默认值，旧导出文件（没有这个字段）解析后会多出 bookmarks:[]，校验和必然对不上而被拒。
   * 空清单时导出也不写这个键，旧文件与新文件双向兼容。
   */
  bookmarks: z.array(zBookmark).optional(),
});
export type ExportBundle = z.infer<typeof zExportBundle>;
