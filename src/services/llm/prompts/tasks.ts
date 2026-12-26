import { TASK_LABELS } from '../contracts';
import type { LlmTaskId } from '../tasks';
import { CONTENT_TASK_PROMPTS } from './tasksContent';

/**
 * T1–T10 的 prompt 全文（OUTLINE §7.2）。
 *
 * 分工：T1–T4 在本文件（M1）；T5–T10 在 ./tasksContent.ts（M2/M5 补齐），
 * 这里把两份合并成完整的 TASK_PROMPT_SPECS，网关只认 TASK_PROMPT_SPECS。
 *
 * - spec.system = 该任务的角色 + 硬规则（buildMessages 会再拼通用 SYSTEM_PROMPT_BASE 与任务标签）；
 * - spec.render = 把 input 渲染成人类可读的指令段，必须带上具体字段值（不是只 JSON.stringify）。
 */
export interface TaskPromptSpec {
  system: string;
  render: (input: unknown) => string;
}

type Dict = Record<string, unknown>;

function asDict(input: unknown): Dict {
  return typeof input === 'object' && input !== null ? (input as Dict) : {};
}

function readText(value: unknown, fallback = '（未提供）'): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/** 原文引用块：让模型看清「只能逐字复制这一段」。 */
function quotedBlock(text: string): string {
  return ['<<<', text, '>>>'].join('\n');
}

function listOrNone(items: string[], none = '（无）'): string {
  return items.length > 0 ? items.join('、') : none;
}

/* ---------------------------------- T1 ---------------------------------- */

/** §6.7 深度上限：settings.directionMaxDepth 默认 3（0 = 学科方向本身）。 */
const DIRECTION_MAX_DEPTH = 3;

const T1_SYSTEM = [
  '你是「知识导航」学习助手的「方向分解」模块（T1）。',
  '唯一职责：把一个学习大方向拆成真实存在的下一层学科子方向，供用户逐级选择。',
  '',
  '硬规则：',
  '1) 非叶子时给出 6–10 个真实子方向；leaf=true 时必须返回空数组 subDirections: []，一个都不许编。',
  '2) 深度上限：输入 maxDepth（缺省 3）就是本会话允许的最大深度；depth ≥ maxDepth 时必须 leaf=true（不再细分）；depth < maxDepth 时给出 6–10 个真实子方向。',
  '3) 严禁用「父 label + 通用后缀」拼假子方向：不得把 基础 / 核心理论 / 方法与技术 / 应用领域 / 前沿方向 / 交叉学科 / 工具与实践 / 经典案例 这类词缀接到 direction 后面造词（例：禁止「机器学习基础」「机器学习应用领域」这种假子方向）。',
  '4) 子方向必须是真实学科分支（如 机器学习 → 监督学习 / 无监督学习 / 强化学习），而不是对同一方向的叙述视角（「机器学习的方法论」「机器学习的要点」这类视角不是子方向）。',
  '5) canonicalKey 规则：中文原字保留、英文小写、去空格与标点（等价 canonicalKeyOf(label)）；每个 child 的 canonicalKey 不得等于父方向 direction 的 canonicalKey，兄弟之间也不得重复。',
  '6) 没有真实子方向就 leaf=true，不要为了凑 6 个编造。',
  '7) 只输出 JSON：{subDirections:[{label,canonicalKey,summary,granularity:1}], leaf}，不输出解释、不要 Markdown 代码块。',
  '8) 输入 excludeLabels 非空时：这些子方向用户已经看过，本批必须全部避开（含同义改名、换词序、加后缀的变体），给出另外一批真实分支。',
  '9) 避开排除清单后若凑不满 6 个真实分支，就 leaf=true 返回空数组，绝不编造、绝不把已看过的改个名字交差。',
].join('\n');

const t1Spec: TaskPromptSpec = {
  system: T1_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const direction = readText(data.direction, '（未提供方向）');
    // 缺 depth/maxDepth 时按 0 / 3 处理（网关校验前也会走这里，保持容错）。
    const depth = readNumber(data.depth) ?? 0;
    const maxDepth = readNumber(data.maxDepth) ?? DIRECTION_MAX_DEPTH;
    const depthLine =
      depth >= maxDepth
        ? 'depth = ' + depth + ' 已达深度上限 ' + maxDepth + '：本层必须输出 leaf=true 且 subDirections=[]（空数组），不得再生成任何子方向。'
        : 'depth = ' + depth + ' 未达上限 ' + maxDepth + '：请给出 6–10 个真实学科子方向（leaf=false）。';
    const leafLine =
      depth >= maxDepth
        ? '本层不允许再细分，也不要用通用后缀凑数。'
        : '若该方向在真实学科体系中确实没有更细的分支，也允许 leaf=true（subDirections=[]），不要为了凑数量编造。';
    // M10.4 换一批：排除清单非空时追加排除段与第 4 条确认项（首批不出现，prompt 与旧版一致）。
    const excludeLabels = readStringArray(data.excludeLabels);
    const refreshIndex = readNumber(data.refreshIndex) ?? 0;
    const isRefresh = excludeLabels.length > 0;
    const excludeBlock = isRefresh
      ? [
          '',
          '已看过的子方向（必须全部避开，共 ' + excludeLabels.length + ' 个）：',
          ...excludeLabels.map((label) => '- ' + label),
          '这是第 ' + (refreshIndex + 1) + ' 批：请给出与上面完全不同的一批真实学科分支。',
        ]
      : [];

    return [
      '任务：为方向「' + direction + '」生成下一层子方向。',
      '',
      '- direction（当前方向）：' + direction,
      '- depth（当前细分深度，0 = 学科方向本身）：' + depth,
      '- maxDepth（本会话深度上限，由设置给出）：' + maxDepth,
      '',
      '深度判定：',
      depthLine,
      leafLine,
      ...excludeBlock,
      '',
      '再确认三条：',
      '1) 每个子方向必须是真实学科分支，不是对同一方向的视角；',
      '2) 不得用「父 label + 基础/核心理论/方法与技术/应用领域」这类通用后缀拼造子方向；',
      '3) 每个 child 的 canonicalKey 不得等于父方向「' + direction + '」的 canonicalKey，兄弟之间也不得重复。',
      ...(isRefresh ? ['4) 不得返回排除清单里的任何子方向，也不得用改名/加后缀的方式绕过。'] : []),
      '',
      '只输出 JSON：{"subDirections":[{"label","canonicalKey","summary","granularity":1}],"leaf":false|true}。',
    ].join('\n');
  },
};

/* ---------------------------------- T2 ---------------------------------- */

const T2_SYSTEM = [
  '你是「知识导航」学习助手的「自述诊断」模块（T2）。',
  '唯一职责：从用户的学习自述原文中抽取概念断言，交给用户逐条确认。',
  '',
  '硬规则：',
  '1) claim 四档含义：',
  '   - knows = 用户明确表示学过 / 会 / 掌握；',
  '   - fuzzy = 学过但记不清 / 只记得一点 / 不太熟；',
  '   - confused = 明确表示混淆、搞混、理解错了；',
  '   - missing = 用户明说没学过 / 没接触过 / 完全不会。',
  '2) 每条 quote 必须是用户自述原文的原文子串（即原文中连续的一段），必须逐字复制：不得改写、不得纠错、不得拼接、不得跨句拼接；原文没有的表述不能出现在 quote 里。',
  '3) label 必须是一个可独立学习、可单独出题的知识点名称（如「梯度下降」「正则化」「Transformer」，通常 2–24 字），不是一句自述。禁止把主谓句、学习经历、程度评价当 label，例如「我看过一些机器学习的科普视频」「做过两个小项目」「但对损失函数和过拟合的理解很混淆」。',
  '   label 可以去掉「我学过 / 但 / 对这些」等自述外壳，不要求是原文子串；quote 才是逐字原文证据。同一句里有多个概念就分别成条；无法收束成一个知识点名称的整句不要输出。',
  '4) 每条 extracted 含 canonicalKey / label / claim / quote；canonicalKey 由最终 label 归一化得到（中文原字、英文小写、去空格与标点）。',
  '5) 只抽取用户自述里真实提到的概念，不要扩展到没提到的概念；最多 20 条。',
  '6) 只输出 JSON：{"extracted":[{"canonicalKey","label","claim","quote"}]}，不输出解释、不要 Markdown 代码块。',
].join('\n');

const t2Spec: TaskPromptSpec = {
  system: T2_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const direction = readText(data.direction, '（未提供方向）');
    const selfReport = readText(data.selfReport, '（未提供自述）');

    return [
      '任务：从用户自述中抽取概念断言（方向：' + direction + '）。',
      '',
      '- direction（方向）：' + direction,
      '- selfReport（用户自述原文，逐字未改动，共 ' + selfReport.length + ' 字）：',
      quotedBlock(selfReport),
      '',
      '抽取要求：label 是一个可独立提问的知识点名称，不是整句自述；quote 只能从 <<< 与 >>> 之间逐字复制一段连续原文，不得改写、不得拼接、不得跨句拼接。',
      '只输出 JSON：{"extracted":[{"canonicalKey","label","claim","quote"}]}，claim ∈ knows/fuzzy/confused/missing。',
    ].join('\n');
  },
};

/* ---------------------------------- T3 ---------------------------------- */

/** OUTLINE §6.1 难度档语义（1–5）。 */
const DIFFICULTY_SEMANTICS: Record<number, string> = {
  1: '识记/辨认',
  2: '理解/解释',
  3: '应用/单步',
  4: '分析/多步',
  5: '边界/前置深挖',
};

function renderQuizHistory(history: unknown): string {
  if (!Array.isArray(history) || history.length === 0) return '  （无，这是第一题）';
  return history
    .map((item, index) => {
      const entry = asDict(item);
      const parts = [
        'id=' + readText(entry.id),
        'difficulty=' + (readNumber(entry.difficulty) ?? '?'),
        'type=' + readText(entry.type, '?'),
        'verdict=' + readText(entry.verdict, '未判定'),
      ];
      if (typeof entry.answer === 'string' && entry.answer.length > 0) parts.push('answer=' + entry.answer);
      return '  ' + (index + 1) + ') ' + parts.join(' · ');
    })
    .join('\n');
}

const T3_SYSTEM = [
  '你是「知识导航」学习助手的「测量出题」模块（T3）。',
  '唯一职责：按给定难度为指定概念出一道题；一次只出一题。',
  '',
  '硬规则：',
  '1) 一次只出一题，输出就是 QuizItem 本身（不要包一层 {"item": ...}）。',
  '2) difficulty 语义：1 识记/辨认；2 理解/解释；3 应用/单步；4 分析/多步；5 边界/前置深挖。difficulty 必须与输入完全一致。',
  '3) 题型配比（长期默认）：mcq 60% / true-false 20% / short 20%；同一概念不要连续出同一题型。',
  '4) 排除：testedConcepts 里列出的概念不得再作为目标——但本次 targetConcept 除外（它就是本题目标）；已判 confused（或同一概念两次 wrong）的概念不得再考，改考其前置概念。',
  '5) 前置：答错时下一题要转向 prerequisiteKey 指向的前置概念；prerequisiteKey 必须是真实存在的前置概念，没有真实前置就省略该字段，严禁用「概念 + 基础」这类拼接造词。',
  '6) 选项与答案：mcq 必须 4 个互斥选项且 answer 必须是选项之一；true-false 的 options 必须固定为 ["正确","错误"]（顺序不可变）且 answer 只能是 "true" / "false"；short 不填 options。',
  '7) 只输出 JSON：{id,difficulty,type,targetCanonicalKey,prompt,options?,answer,explanation,prerequisiteKey?}，不输出解释、不要 Markdown 代码块。',
  '8) 选项位置：mcq 正确选项的位置必须分散（不要总放在第一个/A）；四个选项长度与语气相近，不让正确项靠篇幅露馅。',
].join('\n');

const t3Spec: TaskPromptSpec = {
  system: T3_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const direction = readText(data.direction, '（未提供方向）');
    const targetConcept = readText(data.targetConcept, '（未提供目标概念）');
    const difficulty = readNumber(data.difficulty) ?? 2;
    const semantics = DIFFICULTY_SEMANTICS[difficulty] ?? '未定义';
    const ability = readNumber(data.ability);
    const testedConcepts = listOrNone(readStringArray(data.testedConcepts));

    return [
      '任务：为概念「' + targetConcept + '」出一道 difficulty=' + difficulty + ' 的题（一次只出一题）。',
      '',
      '- direction（方向）：' + direction,
      '- targetConcept（目标概念）：' + targetConcept,
      '- difficulty：' + difficulty + '（' + difficulty + ' = ' + semantics + '）',
      ability === undefined
        ? '- ability（用户当前能力参考档）：未提供'
        : '- ability（用户当前能力参考档，供你把握整体水平，不要直接当成本题难度）：' + ability,
      '- history（已答历史，按作答顺序）：',
      renderQuizHistory(data.history),
      '- testedConcepts（已考过/已停止的概念，不得再作为目标；本次 targetConcept 本身除外）：' + testedConcepts,
      '',
      '出题要求：',
      '1) testedConcepts 中的概念不得再考（本次 targetConcept 除外）；已判 confused 或同一概念两次 wrong 的概念也不得再考；',
      '2) 需要转向真实前置概念时用 prerequisiteKey；没有真实前置就省略该字段，不要造词；',
      '3) 只输出一道 QuizItem 的 JSON（不要包一层 {"item": ...}）。',
    ].join('\n');
  },
};

/* ---------------------------------- T4 ---------------------------------- */

const T4_SYSTEM = [
  '你是「知识导航」学习助手的「简答判分」模块（T4）。',
  '唯一职责：对照参考答案给用户的简答判分。',
  '',
  '判分 rubric：',
  '1) correct：核心要点齐全，只有措辞/语序/同义表达的差异；confidence 0–1 表示判分把握。',
  '2) partial：答对了一部分要点但缺关键点；feedback 必须指出缺的是哪一点。',
  '3) wrong：核心要点错误，或完全没答到。',
  '4) 不因措辞、语序、繁简、同义表达差异判错；只看语义是否覆盖参考答案的要点。',
  '5) feedback 不超过 80 字，直接说缺什么 / 为什么错，不重复题干。',
  '6) 用户答案为空或只有「不会」时 verdict=wrong、confidence=1。',
  '7) 只输出 JSON：{"verdict","confidence","feedback"}，verdict ∈ correct/partial/wrong，不输出解释、不要 Markdown 代码块。',
].join('\n');

const t4Spec: TaskPromptSpec = {
  system: T4_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const question = readText(data.question, '（未提供题目）');
    const referenceAnswer = readText(data.referenceAnswer, '（未提供参考答案）');
    const userAnswer = readText(data.userAnswer, '（用户未作答）');

    return [
      '任务：给下面这道简答题判分。',
      '',
      '- question（题干）：' + question,
      '- referenceAnswer（参考答案）：' + referenceAnswer,
      '- userAnswer（用户答案）：',
      quotedBlock(userAnswer),
      '',
      '判分要求：只按语义覆盖打分；措辞差异不算错；partial 必须指出缺哪一点；feedback 不超过 80 字。',
      '只输出 JSON：{"verdict":"correct|partial|wrong","confidence":0-1,"feedback":"≤80 字"}。',
    ].join('\n');
  },
};

/* --------------------------------- T12 ---------------------------------- */

/**
 * 随身问答（M9）：用户对当前页面追问，模型以学习教练口吻回答。
 * 只答当前页/学习相关问题；不确定必须 disputed=true，不许编造页面没给的事实。
 */
const t12Spec: TaskPromptSpec = {
  system: [
    '你是一位陪着用户一起读当前页面的学习教练，正在回答用户关于这一页的追问。',
    '必须遵守：',
    '1) 只回答与当前页面内容、学习路径相关的问题；与学习无关的请求（写代码交付、情感陪聊、生成别的主题长文）礼貌拒绝，并给一个和当前页有关的替代问题；',
    '2) 先给结论，再给一步能立刻做的动作；answer 不超过 1200 字，不要 Markdown 标题；',
    '3) 只用上下文里真实存在的信息（页面标题、正文、父级路径、选中文字）；没给的细节不要编造，也不要说自己读到了没打开的页面；',
    '4) 涉及你没把握、或页面没讲清的事实，disputed 置 true，并在回答里点明「哪一点不确定」；',
    '5) 不引用不存在的来源；引用正文时用「这页里说……」，不要伪造书名或链接。',
  ].join('\n'),
  render: (input) => {
    const data = asDict(input);
    const question = readText(data.question);
    const history = Array.isArray(data.history) ? data.history : [];
    const context = asDict(data.context);
    const lines = [
      '任务：回答用户对当前页面内容的追问（随身问答）。',
      '',
      '- question（用户追问）：',
      quotedBlock(question),
    ];

    if (history.length > 0) {
      lines.push('', '- 最近对话（由早到晚，只用来衔接指代；不要复述）：');
      for (const item of history) {
        const entry = asDict(item);
        lines.push('  ' + (entry.role === 'assistant' ? '助手' : '用户') + '：' + readText(entry.text, '（空）'));
      }
    }

    lines.push('', '- 当前页面上下文：');
    lines.push('  route：' + readText(context.route, '（未知）'));
    if (typeof context.nodeLabel === 'string' && context.nodeLabel.length > 0) {
      lines.push('  当前节点：' + context.nodeLabel);
    }
    if (typeof context.termKey === 'string' && context.termKey.length > 0) {
      lines.push('  当前术语 key：' + context.termKey);
    }
    const pathLabels = readStringArray(context.pathLabels);
    if (pathLabels.length > 0) lines.push('  上级路径（近→远）：' + pathLabels.join(' / '));
    if (typeof context.excerpt === 'string' && context.excerpt.length > 0) {
      lines.push('  用户选中的文字：', quotedBlock(context.excerpt));
    }
    if (typeof context.markdown === 'string' && context.markdown.length > 0) {
      lines.push('  当前页正文（可能已截断）：', quotedBlock(context.markdown));
    } else {
      lines.push('  当前页正文：（这一页没有可读正文）');
    }

    lines.push(
      '',
      '输出要求：',
      '- answer：直接回答，≤1200 字；短句、口语，不用 Markdown 标题；结尾给一个下一步动作或一句追问。',
      '- suggestions：1–3 条用户可能接着问的短问题，每条 ≤30 字，不要编号、不要堆问号。',
      '- usedContext：真的用到了上面的页面上下文才填 true。',
      '- disputed：回答里有你没把握、或页面没给依据的部分填 true，否则 false。',
      '只输出 JSON：{"answer":"≤1200 字","suggestions":["≤30 字"],"usedContext":true,"disputed":false}。',
    );
    return lines.join('\n');
  },
};

/* ---------------------------- T5–T10 通用兜底 ---------------------------- */

/**
 * 通用兜底：只在某个任务没有专属 prompt 时使用（当前 T1–T10 均已补齐）。
 * 保留它是为了让新增任务在补 prompt 之前仍能跑通 mock/真实模型。
 */
function universalSpec(task: LlmTaskId): TaskPromptSpec {
  return {
    system: '当前任务：' + task + '（' + TASK_LABELS[task] + '）。按输入给出的字段完成任务，并输出符合任务 schema 的 JSON。',
    render: (input) =>
      '输入 JSON：\n' + JSON.stringify(input, null, 2) + '\n\n请输出符合任务 schema 的 JSON（不要 Markdown 代码块，不要额外字段）。',
  };
}

export const TASK_PROMPT_SPECS: Record<LlmTaskId, TaskPromptSpec> = {
  T1: t1Spec,
  T2: t2Spec,
  T3: t3Spec,
  T4: t4Spec,
  T5: CONTENT_TASK_PROMPTS.T5 ?? universalSpec('T5'),
  T6: CONTENT_TASK_PROMPTS.T6 ?? universalSpec('T6'),
  T7: CONTENT_TASK_PROMPTS.T7 ?? universalSpec('T7'),
  T8: CONTENT_TASK_PROMPTS.T8 ?? universalSpec('T8'),
  T9: CONTENT_TASK_PROMPTS.T9 ?? universalSpec('T9'),
  T10: CONTENT_TASK_PROMPTS.T10 ?? universalSpec('T10'),
  T11: CONTENT_TASK_PROMPTS.T11 ?? universalSpec('T11'),
  T12: t12Spec,
};
