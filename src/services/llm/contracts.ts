import { z } from 'zod';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { isQuoteFromRawText } from '@/lib/quote';
import type { LlmTaskId } from './tasks';
import {
  zCandidateItem,
  zConfidence,
  zContentExample,
  zContentSourceType,
  zExposure,
  zExtractedClaim,
  zMastery,
  zNodeContent,
  zQuizDifficulty,
  zQuizItem,
  zQuizItemBase,
  zQuizVerdict,
} from '@/types/schemas';

/**
 * T1–T10 的 I/O 契约（OUTLINE §7.2）。prompt 全文在 prompts/ 下按里程碑补齐；
 * 此处锁 schema + 跨字段校验 —— LLM 输出、mock 假数据共用同一套校验。
 */

/** 模型提供的来源草稿：verified 由前端补 false，模型不需要输出。 */
export const zContentSourceDraft = z.object({
  title: z.string().min(1),
  url: z.string().min(1).optional(),
  type: zContentSourceType,
});
export type ContentSourceDraft = z.infer<typeof zContentSourceDraft>;

/* ---------------------------------- T1 ---------------------------------- */

export const zT1Input = z.object({
  direction: z.string().min(1),
  // 当前方向细分深度（0=学科方向本身），用于 §6.7 深度上限护栏
  depth: z.number().int().min(0).max(8).optional(),
  // 深度上限（设置项 directionMaxDepth，1–4；缺省 3）。影响输出，必须进缓存键
  maxDepth: z.number().int().min(1).max(4).optional(),
  // M10.4 换一批：本层已看过的全部子方向 label，必须避开（镜像 zT5Input.excludeLabels）。
  // 带 default，旧调用零改动；首批为空数组时校验行为完全不变。
  excludeLabels: z.array(z.string()).default([]),
  // M10.4 换一批：第几批（0=首批），同时影响 prompt 与缓存键（gateway contentKeyOf）。
  refreshIndex: z.number().int().min(0).max(20).default(0),
});
export const zT1Output = z
  .object({
    subDirections: z
      .array(
        z.object({
          label: z.string().min(1),
          canonicalKey: z.string().min(1),
          summary: z.string(),
          granularity: z.literal(1),
        }),
      )
      .min(0)
      .max(10),
    // leaf=true：已到合适粒度 / 无真实子方向，subDirections 必为空，UI 停止细分（§6.7）
    leaf: z.boolean(),
  })
  .superRefine((val, ctx) => {
    if (val.leaf && val.subDirections.length !== 0) {
      ctx.addIssue({ code: 'custom', message: 'leaf=true 时 subDirections 必须为空' });
    }
    if (!val.leaf && val.subDirections.length < 6) {
      ctx.addIssue({ code: 'custom', message: '非 leaf 时 subDirections 须 6–10 个真实子方向' });
    }
  });
/** T1 输入：用 z.input —— excludeLabels / refreshIndex 带 default，旧调用不必补字段（M10.4）。 */
export type T1Input = z.input<typeof zT1Input>;
export type T1Output = z.infer<typeof zT1Output>;

/* ---------------------------------- T2 ---------------------------------- */

export const zT2Input = z.object({
  direction: z.string().min(1),
  selfReport: z.string().min(1),
});
export const zT2Output = z.object({
  extracted: z.array(zExtractedClaim).max(20),
});
export type T2Input = z.infer<typeof zT2Input>;
export type T2Output = z.infer<typeof zT2Output>;

/* ---------------------------------- T3 ---------------------------------- */

export const zQuizHistoryItem = z.object({
  id: z.string().min(1),
  difficulty: zQuizDifficulty,
  /** 题型：模型据此维持长窗口题型配比（§7.2 T3「60/20/20」）。 */
  type: z.enum(['mcq', 'true-false', 'short']).optional(),
  verdict: zQuizVerdict.optional(),
  answer: z.string().optional(),
});
export type QuizHistoryItem = z.infer<typeof zQuizHistoryItem>;

export const zT3Input = z.object({
  direction: z.string().min(1),
  /** 已归一的目標概念键。 */
  targetConcept: z.string().min(1),
  difficulty: zQuizDifficulty,
  /**
   * 用户当前能力档（§6.1 ③：θ_user 换算成参考难度传给 T3）。
   * 与 difficulty 的差别：difficulty 是本题难度，ability 是模型可用来说明「用户大概在这个水平」的参考。
   */
  ability: zQuizDifficulty.optional(),
  history: z.array(zQuizHistoryItem),
  /** 已停止考察的概念（不含本次 targetConcept，见 quizEngine.next）。 */
  testedConcepts: z.array(z.string()),
});
/** §7.2：T3 直接输出 QuizItem（不包一层 item）。 */
export const zT3Output = zQuizItem;
export type T3Input = z.infer<typeof zT3Input>;
export type T3Output = z.infer<typeof zT3Output>;

/* ---------------------------------- T4 ---------------------------------- */

export const zT4Input = z.object({
  question: z.string().min(1),
  referenceAnswer: z.string().min(1),
  userAnswer: z.string(),
});
export const zT4Output = z.object({
  verdict: zQuizVerdict,
  confidence: z.number().min(0).max(1),
  /** ≤80 字（OUTLINE §7.2）。 */
  feedback: z.string().max(80),
});
export type T4Input = z.infer<typeof zT4Input>;
export type T4Output = z.infer<typeof zT4Output>;

/* ---------------------------------- T5 ---------------------------------- */

export const zT5Input = z.object({
  node: z.object({
    label: z.string().min(1),
    canonicalKey: z.string().min(1),
    summary: z.string().optional(),
    granularity: z.number().int().min(0),
  }),
  /** 用户掌握/混淆摘要（自然语言，来自谱系状态）。 */
  masterySummary: z.string(),
  /** 历史批次全部 label，必须排除（OUTLINE §6.2 / H5）。 */
  excludeLabels: z.array(z.string()),
  count: z.number().int().min(3).max(8),
  mix: z
    .object({
      vertical: z.number().int().min(0),
      horizontal: z.number().int().min(0),
      wildcard: z.number().int().min(0),
    })
    .optional(),
});
export const zT5Output = z.object({
  items: z.array(zCandidateItem).max(8),
});
export type T5Input = z.infer<typeof zT5Input>;
export type T5Output = z.infer<typeof zT5Output>;

/* ---------------------------------- T6 ---------------------------------- */

export const zT6Input = z.object({
  label: z.string().min(1),
  canonicalKey: z.string().min(1),
  granularity: z.number().int().min(0),
  parentPath: z.array(z.string()),
  userState: z
    .object({
      mastery: zMastery,
      exposure: zExposure,
    })
    .optional(),
  /** 用户纠错历史：重新生成时必须避开（OUTLINE §8）。 */
  corrections: z.array(z.string()).optional(),
});
export const zT6Output = z.object({
  /** 含 [[term:key|文本]] / [[kw:key|文本]] 标记。 */
  markdown: z.string().min(1),
  sources: z.array(zContentSourceDraft),
  confidence: zConfidence,
  disputed: z.boolean().optional(),
  /**
   * 这个概念本身的难度 1–5（m06170：知识树排序 + 学习时标注）。
   * 可选：老模型/老缓存不返回时界面按树深估算，不强制修复重试。
   */
  difficulty: zQuizDifficulty.optional(),
  /**
   * 辅助理解的例子（m07570）：prompt 要求每个知识点都必须给；
   * schema 上仍设可选，老模型/老缓存回放不会因此触发修复重试。
   */
  example: zContentExample.optional(),
});
export type T6Input = z.infer<typeof zT6Input>;
export type T6Output = z.infer<typeof zT6Output>;

/* ---------------------------------- T7 ---------------------------------- */

export const zT7Input = z.object({
  termKey: z.string().min(1),
  label: z.string().min(1),
  context: z.string(),
});
export const zT7Output = z.object({
  /** 术语简介 ≤60 字（OUTLINE §3.2 / §7.2）。 */
  brief: z.string().min(1).max(60),
});
export type T7Input = z.infer<typeof zT7Input>;
export type T7Output = z.infer<typeof zT7Output>;

/* ---------------------------------- T8 ---------------------------------- */

export const zT8Input = zT7Input;
export const zT8Output = z.object({
  markdown: z.string().min(1),
  sources: z.array(zContentSourceDraft),
  confidence: zConfidence,
});
export type T8Input = z.infer<typeof zT8Input>;
export type T8Output = z.infer<typeof zT8Output>;

/* ---------------------------------- T9 ---------------------------------- */

export const zT9Input = z.object({
  newLabels: z.array(z.string().min(1)).min(1),
  /** 现有节点只传判定所需字段（label / canonicalKey / summary），不传正文。 */
  existingNodes: z
    .array(
      z.object({
        label: z.string().min(1),
        canonicalKey: z.string().min(1),
        summary: z.string().optional(),
      }),
    )
    .max(200),
});
export const zT9Output = z.object({
  aliases: z.array(
    z.object({
      newLabel: z.string().min(1),
      /** null = 判定为新概念（保守不合并，OUTLINE §6.6）。 */
      existingCanonicalKey: z.string().min(1).nullable(),
      certain: z.boolean(),
    }),
  ),
});
export type T9Input = z.infer<typeof zT9Input>;
export type T9Output = z.infer<typeof zT9Output>;

/* --------------------------------- T10 ---------------------------------- */

export const zT10Input = z.object({
  markdown: z.string().min(1),
  confidence: zConfidence,
  /** §7.2：T10 输入是 T6 输出，sources / disputed 参与判断。 */
  sources: z.array(zContentSourceDraft).optional(),
  disputed: z.boolean().optional(),
});
export const zT10Output = z.object({
  issues: z.array(
    z.object({
      type: z.enum(['factual-risk', 'overclaim', 'missing-source']),
      span: z.string(),
      suggestion: z.string(),
    }),
  ),
  pass: z.boolean(),
});
export type T10Input = z.infer<typeof zT10Input>;
export type T10Output = z.infer<typeof zT10Output>;

/* --------------------------- 跨字段校验器 ------------------------------- */

/**
 * zod 只能校验单条输出的形状；这里补 §7.2 里「输出必须与输入一致」的契约
 * （T2 quote 原文子串、T3 难度/目标一致、T5 排除历史 + 数量、T6/T8 字数、T10 pass 自洽）。
 * 返回 null 表示通过；返回值会进入修复重试提示。
 */
export type OutputValidator = (input: unknown, output: unknown) => string | null;

const validateT1: OutputValidator = (input, output) => {
  const typedInput = input as T1Input;
  // §6.7 本地强制：到达深度上限必须 leaf，杜绝真模型无限细分（审计 MAJOR-9）
  if ((typedInput.depth ?? 0) >= (typedInput.maxDepth ?? 3) && !(output as T1Output).leaf) {
    return `已达深度上限 ${typedInput.maxDepth ?? 3}，必须 leaf=true 停止细分（§6.7）`;
  }
  const parentKey = canonicalKeyOf(typedInput.direction);
  const seen = new Set<string>();
  for (const sub of (output as T1Output).subDirections) {
    const expected = canonicalKeyOf(sub.label);
    if (sub.canonicalKey !== expected) {
      return `subDirection「${sub.label}」的 canonicalKey 应为 ${expected}（当前 ${sub.canonicalKey}）`;
    }
    if (sub.canonicalKey === parentKey) {
      return `subDirection「${sub.label}」不得与父方向相同（§6.7 禁止递归拼接）`;
    }
    if (seen.has(sub.canonicalKey)) {
      return `subDirection「${sub.label}」重复（§6.7 去重）`;
    }
    seen.add(sub.canonicalKey);
  }
  // M10.4 换一批：命中已看过的排除清单 → 违反「整批全换、不重复」（镜像 validateT5）。
  // excludeLabels 为空时是空转，首批行为完全不变。
  const excluded = new Set((typedInput.excludeLabels ?? []).map((label) => canonicalKeyOf(label)));
  if (excluded.size > 0) {
    for (const sub of (output as T1Output).subDirections) {
      if (excluded.has(canonicalKeyOf(sub.label)) || excluded.has(sub.canonicalKey)) {
        return `子方向「${sub.label}」命中已看过的排除清单（换一批必须整批全换）`;
      }
    }
  }
  return null;
};

const validateT2: OutputValidator = (input, output) => {
  const { selfReport } = input as T2Input;
  for (const claim of (output as T2Output).extracted) {
    // 与 selfReport.ts 的本地校验共用同一判定：忽略空白差异，其余必须逐字来自原文
    if (!isQuoteFromRawText(claim.quote, selfReport)) {
      return `quote「${claim.quote}」不是自述原文的子串`;
    }
  }
  return null;
};

const validateT3: OutputValidator = (input, output) => {
  const typedInput = input as T3Input;
  const item = output as T3Output;
  if (item.difficulty !== typedInput.difficulty) {
    return `题目难度应为 ${typedInput.difficulty}，实际 ${item.difficulty}`;
  }
  const expectedKey = canonicalKeyOf(typedInput.targetConcept);
  if (item.targetCanonicalKey !== expectedKey) {
    return `targetCanonicalKey 应为 ${expectedKey}，实际 ${item.targetCanonicalKey}`;
  }
  return null;
};

const validateT5: OutputValidator = (input, output) => {
  const typedInput = input as T5Input;
  const { items } = output as T5Output;
  // §6.2 软降级：数量「有几张显示几张」，只要 ≥1 且 ≤count（原来 ===count 在后期排除清单变大时
  // 会修复 2 次后硬抛 LlmError，候选页死路）；排除清单命中仍触发修复重试，candidateEngine 本地过滤兜底（审计 MAJOR-4）
  if (items.length === 0) return '候选为空（至少 1 张）';
  if (items.length > typedInput.count) return `候选数量不应超过 ${typedInput.count}，实际 ${items.length}`;
  const excluded = new Set(typedInput.excludeLabels.map((label) => canonicalKeyOf(label)));
  for (const item of items) {
    if (excluded.has(canonicalKeyOf(item.label)) || excluded.has(item.canonicalKey)) {
      return `候选「${item.label}」命中历史批次排除清单`;
    }
  }
  const keys = new Set(items.map((item) => item.canonicalKey));
  if (keys.size !== items.length) return '候选 canonicalKey 有重复';
  return null;
};

const contentLength = (min: number, max: number, label: string): OutputValidator => (_input, output) => {
  const length = ((output as { markdown: string }).markdown ?? '').length;
  if (length < min || length > max) return `${label} markdown 长度应为 ${min}–${max} 字，实际 ${length}`;
  return null;
};

const validateT9: OutputValidator = (input, output) => {
  const typedInput = input as T9Input;
  const { aliases } = output as T9Output;
  if (aliases.length !== typedInput.newLabels.length) {
    return `别名判定条数应为 ${typedInput.newLabels.length}，实际 ${aliases.length}`;
  }
  for (const alias of aliases) {
    if (!typedInput.newLabels.includes(alias.newLabel)) {
      return `别名「${alias.newLabel}」不在输入 newLabels 中`;
    }
  }
  return null;
};

const validateT10: OutputValidator = (_input, output) => {
  const typedOutput = output as T10Output;
  if (typedOutput.pass !== (typedOutput.issues.length === 0)) {
    return 'pass 必须与 issues 是否为空一致';
  }
  return null;
};

/** 流式 partial → 当前累计正文（T6/T8 的 markdown 字段）。 */
function readPartialMarkdown(partial: unknown): string | undefined {
  if (typeof partial !== 'object' || partial === null) return undefined;
  const markdown = (partial as { markdown?: unknown }).markdown;
  return typeof markdown === 'string' && markdown.length > 0 ? markdown : undefined;
}

/* ---------------------------------- T11 ---------------------------------- */

/** 方向详情（入口「点一下先看详细说明再确认」门）：只读预览，不写认知状态。 */
export const zT11Input = z.object({
  label: z.string().min(1),
  /** 全路径（如 计算机/人工智能/机器学习），影响详情的上下文措辞 → 进缓存键。 */
  path: z.string().optional(),
  depth: z.number().int().min(0).max(8).optional(),
});
export const zT11Output = z
  .object({
    label: z.string().min(1),
    overview: z.string().min(40).max(400),
    coverage: z.array(z.string().min(1)).min(3).max(6),
    prerequisites: z.array(z.string().min(1)).max(4),
    outcomes: z.array(z.string().min(1)).min(1).max(3),
  })
  .superRefine((val, ctx) => {
    if (new Set(val.coverage).size !== val.coverage.length) {
      ctx.addIssue({ code: 'custom', message: 'coverage 不得重复' });
    }
    if (new Set(val.outcomes).size !== val.outcomes.length) {
      ctx.addIssue({ code: 'custom', message: 'outcomes 不得重复' });
    }
    if (val.prerequisites.some((p) => canonicalKeyOf(p) === canonicalKeyOf(val.label))) {
      ctx.addIssue({ code: 'custom', message: 'prerequisites 不得包含方向自身' });
    }
  });
export type T11Input = z.infer<typeof zT11Input>;
export type T11Output = z.infer<typeof zT11Output>;

const validateT11: OutputValidator = (input, output) => {
  const typedInput = input as T11Input;
  const typedOutput = output as T11Output;
  if (canonicalKeyOf(typedOutput.label) !== canonicalKeyOf(typedInput.label)) {
    return 'T11 输出 label 必须与输入 label 同键（当前 ' + typedOutput.label + '）';
  }
  for (const item of [...typedOutput.coverage, ...typedOutput.outcomes, ...typedOutput.prerequisites]) {
    if (item.trim().length === 0) return 'T11 列表项不得为空白串';
  }
  return null;
};

/* ---------------------------------- T12 ---------------------------------- */

/**
 * 随身问答（M9，OUTLINE-NEXT §4.3）：流式回答用户对当前页面的追问。
 * context 是 UI 侧采集的页面快照（只采路由/标题/正文/选中文字，不抓 DOM 全文、不做埋点）。
 */
export const zT12Context = z.object({
  /** 当前路由（如 /node/xxx、/term/yyy）。 */
  route: z.string().max(500),
  nodeId: z.string().min(1).max(200).optional(),
  nodeLabel: z.string().min(1).max(200).optional(),
  nodeKey: z.string().min(1).max(200).optional(),
  /** 当前页正文（UI 侧已按段落边界截到 4000 字以内）。 */
  markdown: z.string().max(4000).optional(),
  /** 用户选中的文字（已截到 600 字以内）。 */
  excerpt: z.string().max(600).optional(),
  termKey: z.string().min(1).max(200).optional(),
  /** 从当前节点回溯的父级标签（近→远，最多 6 层）。 */
  pathLabels: z.array(z.string().min(1).max(120)).max(6).optional(),
});

/** 一问一答的滚动历史（§4.3：最多 16 条、每条 ≤4000 字）。 */
export const zT12HistoryItem = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1).max(4000),
});

export const zT12Input = z.object({
  question: z.string().min(1).max(2000),
  history: z.array(zT12HistoryItem).max(16).default([]),
  context: zT12Context.optional(),
});

export const zT12Output = z
  .object({
    answer: z.string().min(1).max(1200),
    /** 用户可能接着问的短问题（1–3 条，每条 ≤30 字）。 */
    suggestions: z.array(z.string().min(1).max(30)).max(3).default([]),
    usedContext: z.boolean().default(false),
    disputed: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.answer.trim().length === 0) {
      ctx.addIssue({ code: 'custom', message: 'answer 不得为空白串' });
    }
  });
export type T12Context = z.infer<typeof zT12Context>;
export type T12HistoryItem = z.infer<typeof zT12HistoryItem>;
export type T12Input = z.infer<typeof zT12Input>;
export type T12Output = z.infer<typeof zT12Output>;

/** 流式 partial → 当前累计回答（T12 的 answer 字段）。 */
function readPartialAnswer(partial: unknown): string | undefined {
  if (typeof partial !== 'object' || partial === null) return undefined;
  const answer = (partial as { answer?: unknown }).answer;
  return typeof answer === 'string' && answer.length > 0 ? answer : undefined;
}

const validateT12: OutputValidator = (_input, output) => {
  const typedOutput = output as T12Output;
  if (typedOutput.answer.trim().length === 0) return 'T12 answer 不得为空白串';
  if (new Set(typedOutput.suggestions).size !== typedOutput.suggestions.length) {
    return 'T12 suggestions 不得重复';
  }
  return null;
};

/* ------------------------------ 汇总契约 -------------------------------- */

export interface TaskContracts {
  T1: { input: T1Input; output: T1Output };
  T2: { input: T2Input; output: T2Output };
  T3: { input: T3Input; output: T3Output };
  T4: { input: T4Input; output: T4Output };
  T5: { input: T5Input; output: T5Output };
  T6: { input: T6Input; output: T6Output };
  T7: { input: T7Input; output: T7Output };
  T8: { input: T8Input; output: T8Output };
  T9: { input: T9Input; output: T9Output };
  T10: { input: T10Input; output: T10Output };
  T11: { input: T11Input; output: T11Output };
  T12: { input: T12Input; output: T12Output };
}

export interface AnyTaskSpec {
  id: LlmTaskId;
  inputSchema: z.ZodTypeAny;
  /** 严格校验（可含 refine）；网关用它做最终校验。 */
  outputSchema: z.ZodTypeAny;
  /**
   * 传给 AI SDK generateObject 的 schema（需可转 JSON Schema，故不含 superRefine）。
   * 缺省同 outputSchema。
   */
  generationSchema?: z.ZodTypeAny;
  /** 结构化任务 0.2；内容任务 0.7（OUTLINE §7.1）。 */
  temperature: number;
  /** 是否持久缓存（OUTLINE §7.2 缓存列）。 */
  cacheable: boolean;
  /** 跨字段校验（§7.2 里 schema 表达不了的契约）。 */
  validateOutput?: OutputValidator;
  /**
   * 流式任务的增量提取器（§7.2 T6/T8）：把 partial 对象里的正文抽成字符串，
   * 网关把它当「当前累计文本快照」回调给调用方（UI 直接 setText）。
   * 最终正确性仍由 outputSchema 校验，partial 仅供显示。
   */
  streamTextOf?: (partial: unknown) => string | undefined;
}

export const TASK_SPECS: Record<LlmTaskId, AnyTaskSpec> = {
  T1: {
    id: 'T1',
    inputSchema: zT1Input,
    outputSchema: zT1Output,
    temperature: 0.2,
    cacheable: true,
    validateOutput: validateT1,
  },
  T2: {
    id: 'T2',
    inputSchema: zT2Input,
    outputSchema: zT2Output,
    temperature: 0.2,
    cacheable: false,
    validateOutput: validateT2,
  },
  T3: {
    id: 'T3',
    inputSchema: zT3Input,
    outputSchema: zT3Output,
    generationSchema: zQuizItemBase,
    temperature: 0.2,
    cacheable: false,
    validateOutput: validateT3,
  },
  T4: { id: 'T4', inputSchema: zT4Input, outputSchema: zT4Output, temperature: 0.2, cacheable: false },
  T5: {
    id: 'T5',
    inputSchema: zT5Input,
    outputSchema: zT5Output,
    temperature: 0.2,
    cacheable: false,
    validateOutput: validateT5,
  },
  T6: {
    id: 'T6',
    inputSchema: zT6Input,
    outputSchema: zT6Output,
    temperature: 0.7,
    cacheable: true,
    validateOutput: contentLength(600, 1200, 'T6'),
    streamTextOf: (partial) => readPartialMarkdown(partial),
  },
  T7: { id: 'T7', inputSchema: zT7Input, outputSchema: zT7Output, temperature: 0.2, cacheable: true },
  T8: {
    id: 'T8',
    inputSchema: zT8Input,
    outputSchema: zT8Output,
    temperature: 0.7,
    cacheable: true,
    validateOutput: contentLength(300, 600, 'T8'),
    streamTextOf: (partial) => readPartialMarkdown(partial),
  },
  T9: {
    id: 'T9',
    inputSchema: zT9Input,
    outputSchema: zT9Output,
    temperature: 0.2,
    cacheable: false,
    validateOutput: validateT9,
  },
  T10: {
    id: 'T10',
    inputSchema: zT10Input,
    outputSchema: zT10Output,
    temperature: 0.2,
    // T10 是对已生成正文的自检；同一正文/来源/置信度输入可确定性重放。
    // 开启缓存让强制重生成但正文未变的 T10 省掉一次完整模型往返。
    cacheable: true,
    validateOutput: validateT10,
  },
  T11: {
    id: 'T11',
    inputSchema: zT11Input,
    outputSchema: zT11Output,
    temperature: 0.3,
    cacheable: true,
    validateOutput: validateT11,
  },
  T12: {
    id: 'T12',
    inputSchema: zT12Input,
    outputSchema: zT12Output,
    temperature: 0.5,
    cacheable: false,
    validateOutput: validateT12,
    streamTextOf: (partial) => readPartialAnswer(partial),
  },
};

/** 供 UI 展示的任务中文名。 */
export const TASK_LABELS: Record<LlmTaskId, string> = {
  T1: '方向分解',
  T2: '自述诊断',
  T3: '测量出题',
  T4: '简答判分',
  T5: '候选批生成',
  T6: '节点内容',
  T7: '术语简介',
  T8: '术语详细',
  T9: '别名判定',
  T10: '内容自检',
  T11: '方向详情',
  T12: '随身问答',
};

/** 把 T6/T8 输出的来源草稿补上 verified:false（OUTLINE §5）。 */
export function toContentSources(drafts: ContentSourceDraft[]): z.infer<typeof zNodeContent>['sources'] {
  return drafts.map((draft) => ({ ...draft, verified: false as const }));
}
