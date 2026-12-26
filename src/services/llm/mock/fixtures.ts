import { canonicalKeyOf, normalizeLabel } from '@/lib/canonicalKey';
import { isLikelyConceptLabel } from '@/lib/conceptLabel';
import type { CandidateItem, Claim, QuizDifficulty, Relation } from '@/types';
import type {
  T1Input,
  T1Output,
  T10Input,
  T10Output,
  T11Input,
  T11Output,
  T12Input,
  T12Output,
  T2Input,
  T2Output,
  T3Input,
  T3Output,
  T4Input,
  T4Output,
  T5Input,
  T5Output,
  T6Input,
  T6Output,
  T7Input,
  T7Output,
  T8Input,
  T8Output,
  T9Input,
  T9Output,
} from '../contracts';
import type { LlmTaskId } from '../tasks';

/**
 * mock 模式的确定性假数据（OUTLINE §7.1：mock 必须无 key 跑通全流程）。
 * 要求：同一输入必得同一输出；输出必须通过 contracts.ts 的 zod schema。
 * 所有内容标注 mock，避免被误当成真实知识；真模型路径见 providers/aiSdk.ts。
 */

/* ---------------------------------- T1 ---------------------------------- */

/**
 * 每个方向 16 个真实分支：前 8 个 = 原 8 个（顺序不动，现有断言/e2e 不破），
 * 后 8 个是 M10.4「换一批」用的新增真实分支（OUTLINE-M10 §3.4.4 表，照抄，不许自编）。
 */
const SUB_DIRECTION_MAP: Record<string, string[]> = {
  计算机: ['人工智能', '数据库', '操作系统', '计算机网络', '软件工程', '计算机组成原理', '数据结构与算法', '编程语言理论', '编译原理', '计算机图形学', '信息安全', '计算机体系结构', '分布式系统', '人机交互', '计算理论', '嵌入式系统'],
  人工智能: ['机器学习', '深度学习', '自然语言处理', '计算机视觉', '强化学习', '知识图谱', '机器人学', '语音识别', '多智能体系统', '推荐系统', '生成模型', '模式识别', '进化计算', '模糊系统', '智能规划', '机器翻译'],
  数据库: ['关系数据库', 'SQL 与查询优化', '事务与并发控制', '索引与存储引擎', '分布式数据库', 'NoSQL', '数据仓库', '数据库设计', '图数据库', '时序数据库', '内存数据库', '数据集成', '数据治理', '流数据处理', '数据建模', '数据库安全'],
  机器学习: ['监督学习', '无监督学习', '深度学习', '强化学习', '模型评估', '特征工程', '正则化', '集成学习', '半监督学习', '自监督学习', '迁移学习', '联邦学习', '概率图模型', '核方法', '降维', '在线学习'],
  操作系统: ['进程管理', '内存管理', '文件系统', '设备管理', '并发与同步', '虚拟化', '死锁', '调度算法', '实时操作系统', '分布式操作系统', '内核安全', '存储管理', '网络协议栈', '容器技术', '系统调用', '启动与引导'],
  计算机网络: ['物理层', '数据链路层', '网络层', '传输层', '应用层', '网络安全', '无线网络', '网络协议', '软件定义网络', '网络测量', '拥塞控制', '路由算法', '内容分发网络', '物联网网络', '网络仿真', '协议工程'],
  数学: ['数学分析', '线性代数', '概率论', '离散数学', '数论', '拓扑学', '微分方程', '数理统计', '抽象代数', '实变函数', '复变函数', '泛函分析', '微分几何', '组合数学', '运筹学', '数值分析'],
  物理: ['经典力学', '电磁学', '热力学', '量子力学', '相对论', '光学', '统计物理', '凝聚态物理', '原子物理', '核物理', '粒子物理', '天体物理', '等离子体物理', '声学', '流体力学', '计算物理'],
  经济学: ['微观经济学', '宏观经济学', '计量经济学', '博弈论', '发展经济学', '货币银行学', '国际经济学', '行为经济学', '劳动经济学', '产业组织', '公共经济学', '金融经济学', '环境经济学', '经济史', '制度经济学', '实验经济学'],
  心理学: ['认知心理学', '发展心理学', '社会心理学', '临床心理学', '神经心理学', '人格心理学', '教育心理学', '实验心理学', '工业与组织心理学', '健康心理学', '运动心理学', '法律心理学', '咨询心理学', '心理测量学', '比较心理学', '积极心理学'],
  历史: ['中国古代史', '中国近代史', '世界古代史', '世界近代史', '史学理论', '考古学', '历史地理学', '专门史', '世界现代史', '中国现代史', '经济史', '社会史', '思想史', '科技史', '口述史', '历史文献学'],
  生物: ['分子生物学', '细胞生物学', '遗传学', '生态学', '进化生物学', '微生物学', '生理学', '生物信息学', '植物学', '动物学', '发育生物学', '免疫学', '神经生物学', '生物化学', '合成生物学', '保护生物学'],
  化学: ['有机化学', '无机化学', '物理化学', '分析化学', '高分子化学', '生物化学', '材料化学', '计算化学', '电化学', '光化学', '核化学', '环境化学', '药物化学', '催化化学', '胶体化学', '有机合成'],
  法学: ['宪法学', '民法学', '刑法学', '行政法学', '国际法学', '诉讼法学', '经济法学', '法理学', '商法学', '知识产权法学', '环境与资源保护法学', '劳动与社会保障法学', '国际私法学', '国际经济法学', '法律史学', '比较法学'],
  医学: ['解剖学', '生理学', '病理学', '药理学', '内科学', '外科学', '诊断学', '免疫学', '儿科学', '妇产科学', '精神病学', '影像医学', '麻醉学', '急诊医学', '流行病学', '康复医学'],
  语言学: ['语音学', '音系学', '形态学', '句法学', '语义学', '语用学', '社会语言学', '历史语言学', '心理语言学', '神经语言学', '计算语言学', '类型学', '方言学', '文字学', '语料库语言学', '二语习得'],
  哲学: ['形而上学', '认识论', '伦理学', '逻辑学', '美学', '政治哲学', '科学哲学', '心灵哲学', '语言哲学', '宗教哲学', '法哲学', '技术哲学', '现象学', '分析哲学', '中国哲学', '西方哲学史'],
};

/** §6.7 方向细分深度上限（设置项 directionMaxDepth 的 mock 定值）：到顶即 leaf，转关键词导航。 */
const DIRECTION_MAX_DEPTH = 3;

/** 每批最多给的子方向数（契约上限 10，mock 给 8 = 原行为）。 */
const T1_BATCH_SIZE = 8;

export function mockT1(input: T1Input): T1Output {
  const direction = input.direction.trim();
  const depth = input.depth ?? 0;
  const maxDepth = input.maxDepth ?? DIRECTION_MAX_DEPTH;
  const labels = SUB_DIRECTION_MAP[direction];
  // 深度到顶 或 分类表耗尽 → 诚实返回 leaf；绝不「父label+通用后缀」递归拼接（§6.7 bug 根因）
  if (depth >= maxDepth || !labels) {
    return { subDirections: [], leaf: true };
  }
  // M10.4 换一批：已看过的 label 全部剔除（归一化比对，镜像 mockT5 的 rotation 手法）。
  const excluded = new Set((input.excludeLabels ?? []).map((label) => canonicalKeyOf(label)));
  const remaining = labels.filter((label) => !excluded.has(canonicalKeyOf(label)));
  // 真实分支被看遍（或不足契约下限 6）→ 诚实 leaf，不凑数、不把看过的改个名字交差
  if (remaining.length < 6) {
    return { subDirections: [], leaf: true };
  }
  const rotation = (input.refreshIndex ?? 0) % remaining.length;
  const picked = Array.from({ length: Math.min(T1_BATCH_SIZE, remaining.length) }, (_, i) => remaining[(rotation + i) % remaining.length]!);
  return {
    subDirections: picked.map((label) => ({
      label,
      canonicalKey: canonicalKeyOf(label),
      summary: `${label}是「${direction}」的一个分支方向，建议先建立其核心概念图。`,
      granularity: 1 as const,
    })),
    leaf: false,
  };
}

/* ---------------------------------- T2 ---------------------------------- */

function inferClaim(segment: string): Claim {
  if (/(没学过|没接触|没系统|没看过|零基础)/u.test(segment)) return 'missing';
  if (/(不懂|不会|混乱|混淆|说不清|讲不清)/u.test(segment)) return 'confused';
  if (/(模糊|大概|好像|不熟|忘了|记不清)/u.test(segment)) return 'fuzzy';
  if (/(知道|学过|看过|了解|做过|用过|上手)/u.test(segment)) return 'knows';
  return 'fuzzy';
}

/**
 * 自述里高频出现、但不在方向分类或 T5 相关概念表里的词。mock 的 T2 只认这些已知概念，
 * 不再按逗号/句号切句子后把整句当概念。真正的开放域概念抽取由 T2 的真模型接口负责。
 */
const SELF_REPORT_COMMON_CONCEPTS = [
  '偏导数', '导数', '梯度', '矩阵', '向量', '概率', '统计', '微积分', '极限', '方差', '偏差',
  '线性回归', '逻辑回归', '决策树', '随机森林', '支持向量机', 'SVM', '朴素贝叶斯', '神经网络',
  '反向传播', '卷积神经网络', 'Transformer', '自然语言处理', '计算机视觉', '训练集', '测试集', '验证集',
  '模型评估', '过拟合', '欠拟合', '泛化', '正则化', '特征工程', '学习率', '损失函数', '梯度下降',
  '随机梯度下降', '监督学习', '无监督学习', '强化学习', '深度学习', '机器学习', '人工智能', '数据结构与算法',
  '排序', '哈希表', '链表', '二叉树', '递归', 'SQL', 'Python', 'C++', 'Java',
];

const SELF_REPORT_SEGMENT_BREAK = /[，。！？；、\n\r]/u;

function selfReportVocabulary(): string[] {
  return Array.from(new Set([
    ...Object.keys(SUB_DIRECTION_MAP),
    ...Object.values(SUB_DIRECTION_MAP).flat(),
    ...Object.keys(RELATED_CONCEPTS),
    ...Object.values(RELATED_CONCEPTS).flatMap((seeds) => seeds.map((seed) => seed.label)),
    ...SELF_REPORT_COMMON_CONCEPTS,
  ]));
}

/** 取命中概念所在的原始分句作为 quote：它一定是原文的连续子串。 */
function selfReportQuoteAt(text: string, start: number, end: number): string {
  let left = start;
  let right = end;
  while (left > 0 && !SELF_REPORT_SEGMENT_BREAK.test(text[left - 1] ?? '')) left -= 1;
  while (right < text.length && !SELF_REPORT_SEGMENT_BREAK.test(text[right] ?? '')) right += 1;
  return text.slice(left, right).trim();
}

export function mockT2(input: T2Input): T2Output {
  const text = input.selfReport;
  const lowered = text.toLowerCase();
  const candidates: Array<{ label: string; start: number; end: number }> = [];
  for (const label of selfReportVocabulary()) {
    const needle = label.toLowerCase();
    if (!isLikelyConceptLabel(label)) continue;
    let from = 0;
    while (from <= lowered.length - needle.length) {
      const start = lowered.indexOf(needle, from);
      if (start < 0) break;
      candidates.push({ label, start, end: start + needle.length });
      from = start + needle.length;
    }
  }
  // 先长词后短词：命中「随机梯度下降」后，不再把它里面的「梯度下降」重复抽成另一条。
  candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const taken: Array<[number, number]> = [];
  const chosen: Array<{ label: string; start: number }> = [];
  for (const candidate of candidates) {
    if (taken.some(([start, end]) => candidate.start < end && candidate.end > start)) continue;
    taken.push([candidate.start, candidate.end]);
    chosen.push({ label: candidate.label, start: candidate.start });
  }
  chosen.sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  const extracted: T2Output['extracted'] = [];
  for (const match of chosen) {
    const canonicalKey = canonicalKeyOf(match.label);
    if (seen.has(canonicalKey)) continue;
    const quote = selfReportQuoteAt(text, match.start, match.start + match.label.length);
    seen.add(canonicalKey);
    extracted.push({ canonicalKey, label: match.label, claim: inferClaim(quote), quote });
    if (extracted.length >= 20) break;
  }
  return { extracted };
}

/* ---------------------------------- T3 ---------------------------------- */

interface McqTemplate {
  prompt: (concept: string) => string;
  options: string[];
  explanation: (concept: string) => string;
}

const MCQ_TEMPLATES: McqTemplate[] = [
  {
    prompt: (c) => `关于「${c}」，下列说法最接近其定义的是？`,
    options: ['它描述一类问题及其解决思路', '它只与历史事件有关', '它是一种编程语言', '它只适用于考试'],
    explanation: (c) => `示例题（mock）：${c} 的答案需要结合定义与前提判断。`,
  },
  {
    prompt: (c) => `「${c}」最常用于解决哪类问题？`,
    options: ['从输入中总结规律并做预测', '纯记忆背诵', '排版与视觉设计', '硬件选购'],
    explanation: (c) => `示例题（mock）：${c} 的用途要结合输入输出关系理解。`,
  },
  {
    prompt: (c) => `在一个新场景中使用「${c}」前，最应该先确认什么？`,
    options: ['前提假设是否成立', '是否有现成答案', '老师是否讲过', '题目分值多少'],
    explanation: (c) => `示例题（mock）：${c} 的适用条件优先于套公式。`,
  },
  {
    prompt: (c) => `下列哪种情况说明「${c}」可能不适用？`,
    options: ['数据分布与训练时差异很大', '问题很常见', '有明确标准答案', '你刚学过它'],
    explanation: (c) => `示例题（mock）：${c} 的边界条件决定它何时失效。`,
  },
  {
    prompt: (c) => `关于「${c}」的边界，最稳妥的判断是？`,
    options: ['结合前提条件与反例验证，而非绝对化', '只要有公式就一定对', '结论永远成立', '越复杂越正确'],
    explanation: (c) => `示例题（mock）：${c} 的结论都有前提，需要反例检验。`,
  },
];

const QUIZ_TYPE_CYCLE = ['mcq', 'mcq', 'mcq', 'true-false', 'short'] as const;

/** §6.7 扩展：前置概念必须是真实概念，绝不「父label+基础」拼造（无真实前置则省略）。 */
const REAL_PREREQ: Record<string, string> = {
  梯度下降: '链式法则',
  监督学习: '概率论',
  机器学习: '线性代数',
  深度学习: '机器学习',
  强化学习: '马尔可夫决策过程',
};

/** 确定性种子（FNV-1a 简版）：同一题同一概念洗牌结果稳定，e2e 可复现。 */
function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 + Fisher–Yates：不改动原数组。 */
function shuffleSeeded<T>(list: readonly T[], seed: number): T[] {
  const out = [...list];
  let a = seed >>> 0;
  const rand = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function mockT3(input: T3Input): T3Output {
  const concept = input.targetConcept;
  const difficulty: QuizDifficulty = input.difficulty;
  const historyLength = input.history.length;
  const type = QUIZ_TYPE_CYCLE[historyLength % QUIZ_TYPE_CYCLE.length];
  const id = `mock-q-${difficulty}-${historyLength}`;
  const prerequisiteKey = difficulty >= 2 ? REAL_PREREQ[concept] : undefined;
  const base = {
    id,
    difficulty,
    targetCanonicalKey: canonicalKeyOf(concept),
    ...(prerequisiteKey === undefined ? {} : { prerequisiteKey }),
  };

  if (type === 'mcq') {
    const template = MCQ_TEMPLATES[(difficulty - 1) % MCQ_TEMPLATES.length];
    // 正确项原本恒在 options[0]（用户实测「所有答案都是A」）：按题号种子洗牌，位置分散且可复现。
    const options = shuffleSeeded(template.options, hashSeed(id + '|' + concept));
    return {
      ...base,
      type: 'mcq',
      prompt: template.prompt(concept),
      options,
      answer: template.options[0],
      explanation: template.explanation(concept),
    };
  }

  if (type === 'true-false') {
    return {
      ...base,
      type: 'true-false',
      prompt: `判断：学习「${concept}」时，先明确定义与适用条件，再看进阶内容，是更稳妥的顺序。`,
      options: ['正确', '错误'],
      answer: 'true',
      explanation: '示例题（mock）：先定义后细节是通用的学习顺序。',
    };
  }

  return {
    ...base,
    type: 'short',
    prompt: `用自己的话简述「${concept}」的核心思想。`,
    answer: `说明${concept}解决什么问题、基本做法与适用条件。`,
    explanation: '示例判分（mock）：看是否覆盖定义、做法、适用条件三要素。',
  };
}

/* ---------------------------------- T4 ---------------------------------- */

function bigrams(text: string): Set<string> {
  const chars = Array.from(normalizeLabel(text));
  const grams = new Set<string>();
  if (chars.length === 0) return grams;
  if (chars.length === 1) {
    grams.add(chars[0]);
    return grams;
  }
  for (let i = 0; i < chars.length - 1; i += 1) grams.add(chars[i] + chars[i + 1]);
  return grams;
}

function clip(text: string, maxLength: number): string {
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

export function mockT4(input: T4Input): T4Output {
  const user = normalizeLabel(input.userAnswer);
  const reference = normalizeLabel(input.referenceAnswer);
  if (user.length === 0) {
    return { verdict: 'wrong', confidence: 0.9, feedback: '未作答，先尝试写出你记得的要点。' };
  }
  const referenceGrams = bigrams(reference);
  const userGrams = bigrams(user);
  let hit = 0;
  referenceGrams.forEach((gram) => {
    if (userGrams.has(gram)) hit += 1;
  });
  const recall = referenceGrams.size === 0 ? 0 : hit / referenceGrams.size;

  // mock 判分用 bigram 覆盖率近似语义重合；阈值刻意宽松，只保证 e2e 可复现。
  if (recall >= 0.25) {
    return {
      verdict: 'correct',
      confidence: Math.min(0.95, 0.6 + recall * 0.35),
      feedback: '覆盖了参考答案的主要要点，理解到位。',
    };
  }
  if (recall >= 0.1) {
    return {
      verdict: 'partial',
      confidence: 0.6,
      feedback: clip(`抓到了一部分要点，建议补充：${reference}`, 80),
    };
  }
  return {
    verdict: 'wrong',
    confidence: 0.85,
    feedback: clip(`与参考答案差距较大，建议先回顾：${reference}`, 80),
  };
}

/* ---------------------------------- T5 ---------------------------------- */

interface CandidateSeed {
  label: string;
  relation: Relation;
  reason: string;
}

/**
 * 真实候选概念表：优先给出「该概念真实存在的子方向 / 相邻概念」（OUTLINE §6.7 第 9 条：
 * 绝不拼造「父 label + 后缀」，否则点进去再生成会递归口吃，如「计算机的形式化定义的典型推导」）。
 * 方向类概念的子方向直接由 SUB_DIRECTION_MAP 派生；常见叶子概念手写真实相关概念。
 */
const RELATED_CONCEPTS: Record<string, CandidateSeed[]> = {
  梯度下降: [
    { label: '学习率', relation: 'related', reason: '最常一起调的参数' },
    { label: '损失函数', relation: 'prerequisite', reason: '先明确在优化什么' },
    { label: '随机梯度下降', relation: 'related', reason: '工程上的常用变体' },
    { label: '动量法', relation: 'related', reason: '加速收敛的改法' },
    { label: 'Adam 优化器', relation: 'application', reason: '工业界默认选择' },
    { label: '凸优化', relation: 'prerequisite', reason: '理解收敛性的前提' },
  ],
  监督学习: [
    { label: '分类', relation: 'subtopic', reason: '离型输出的任务' },
    { label: '回归', relation: 'subtopic', reason: '连续输出的任务' },
    { label: '过拟合', relation: 'related', reason: '最常见的失效模式' },
    { label: '正则化', relation: 'related', reason: '对付过拟合的手段' },
    { label: '交叉验证', relation: 'application', reason: '评估模型的可靠做法' },
  ],
  深度学习: [
    { label: '反向传播', relation: 'prerequisite', reason: '训练的核心算法' },
    { label: '卷积神经网络', relation: 'subtopic', reason: '视觉任务的经典结构' },
    { label: 'Transformer', relation: 'subtopic', reason: '序列建模的主流架构' },
    { label: '过拟合', relation: 'related', reason: '容量大时更容易发生' },
  ],
};

/** 兜底候选：分类表未覆盖的概念，用不依赖父 label 的通用学习节点（不拼造、不口吃）。 */
const GENERIC_CANDIDATES: CandidateSeed[] = [
  { label: '形式化定义', relation: 'subtopic', reason: '补上精确定义' },
  { label: '适用前提与边界', relation: 'application', reason: '明确成立条件' },
  { label: '典型反例', relation: 'application', reason: '用反例检验理解' },
  { label: '前置知识清单', relation: 'prerequisite', reason: '补齐缺的前置' },
  { label: '与相近概念的区别', relation: 'confusable', reason: '辨析易混点' },
  { label: '典型应用场景', relation: 'application', reason: '看它被用在哪' },
  { label: '常见误解', relation: 'confusable', reason: '避开常见的坑' },
];

function candidateSeedsOf(nodeLabel: string): CandidateSeed[] {
  const own = RELATED_CONCEPTS[nodeLabel];
  const branches = SUB_DIRECTION_MAP[nodeLabel];
  const seeds: CandidateSeed[] = [];
  if (branches !== undefined) {
    const branchReasons = ['更细一级的分支', '该方向的关键组成', '顺着它继续下钻'];
    branches.forEach((label, index) => {
      seeds.push({ label, relation: 'subtopic', reason: branchReasons[index % branchReasons.length] ?? '更细一级的分支' });
    });
  }
  if (own !== undefined) seeds.push(...own);
  return seeds.length > 0 ? seeds : GENERIC_CANDIDATES;
}

export function mockT5(input: T5Input): T5Output {
  const count = input.count;
  const verticalCount = Math.max(1, Math.floor(count * 0.4));
  const horizontalCount = Math.max(1, Math.floor(count * 0.4));
  const excluded = new Set(input.excludeLabels.map((label) => canonicalKeyOf(label)));
  const used = new Set<string>();
  const picked: CandidateSeed[] = [];

  const seeds = candidateSeedsOf(input.node.label);
  // 刷新时排除清单变大 → 起点旋转，配合 excluded 保证新批与上批不重叠（H5 的 mock 侧保障）
  const rotation = input.excludeLabels.length + input.node.granularity;
  const pools: CandidateSeed[][] = [seeds, GENERIC_CANDIDATES];
  for (const pool of pools) {
    for (let index = 0; picked.length < count && index < pool.length * 2; index += 1) {
      const seed = pool[(rotation + index) % pool.length];
      const key = canonicalKeyOf(seed.label);
      if (excluded.has(key) || used.has(key)) continue;
      used.add(key);
      picked.push(seed);
    }
    if (picked.length >= count) break;
  }

  const directionOf = (index: number): CandidateItem['direction'] =>
    index < verticalCount ? 'vertical' : index < verticalCount + horizontalCount ? 'horizontal' : 'wildcard';

  // 难度（m06170）：mock 也要让「由易到难」看得见，所以按方向给确定性档位，
  // vertical（往下钻）比当前节点难、horizontal 同档、wildcard 最难。
  const baseDifficulty = Math.min(5, input.node.granularity + 1);
  const difficultyOf = (direction: CandidateItem['direction']): CandidateItem['difficulty'] =>
    Math.min(5, Math.max(1, baseDifficulty + (direction === 'vertical' ? 2 : direction === 'horizontal' ? 1 : 3))) as CandidateItem['difficulty'];
  const items: CandidateItem[] = picked.slice(0, count).map((seed, index) => ({
    label: seed.label,
    canonicalKey: canonicalKeyOf(seed.label),
    direction: directionOf(index),
    relation: seed.relation,
    reason: seed.reason,
    difficulty: difficultyOf(directionOf(index)),
  }));
  return { items };
}

/* ---------------------------------- T6 ---------------------------------- */

function padMarkdown(markdown: string, label: string, minLength: number, maxLength: number): string {
  // 8 条互不重复的收尾句：只按顺序补一次，避免同一段话在长文里出现两遍
  const padding = [
    `\n\n（补充说明）学习「${label}」时，建议把定义、例子、反例各写一条，再用自己的话复述一遍；如果复述不出来，就回到前置概念补课。`,
    `\n\n（延伸思考）试着把「${label}」讲给一个完全没接触过的人听：对方能在三分钟内复述要点，才算真正抓住了主干。`,
    `\n\n（实践建议）找一个最小可运行的例子动手做一遍，记录哪一步卡住、缺的是哪个前置概念，再针对性补齐。`,
    `\n\n（边界提醒）任何结论都有适用条件。明确「${label}」在什么假设下成立、假设被破坏时会怎样，比记住结论本身更重要。`,
    `\n\n（对比学习）把「${label}」与最容易混淆的相邻概念并排写两列：相同点、不同点、各自失效条件，混着用的场合自然就分清了。`,
    `\n\n（自测清单）合上资料，用三句话回答：「${label}」解决什么问题、核心步骤是什么、什么情况下不该用它。答不上来的那一条就是下一步要补的地方。`,
    `\n\n（迁移练习）换一个完全不同的场景，试着说明「${label}」是否仍然适用；能说清「为什么适用 / 为什么不适用」，比多背一页定义更有用。`,
    `\n\n（记录习惯）把理解卡壳的位置记下来（哪句话没懂、缺哪个前置），下次回来先解决这些点，学习路径就不会反复重来。`,
  ];
  let text = markdown;
  for (let index = 0; index < padding.length && text.length < minLength; index += 1) {
    text += padding[index];
  }
  if (text.length > maxLength) {
    const cut = text.lastIndexOf('\n\n', maxLength);
    if (cut > minLength) text = text.slice(0, cut);
  }
  return text;
}

/** 标记里的显示文本不能含 | 或 ]]，否则 §7.3 解析会断。 */
function safeMarkupText(text: string): string {
  return text.replace(/\|/gu, '｜').replace(/\]\]/gu, '）');
}

/** §6.7 扩展：T6/T8 标记键只能指向真实概念，绝不「父label+后缀」递归拼接（与 T1 同护栏）。 */
const REAL_RELATED: Record<string, { terms: string[]; keywords: string[] }> = {
  梯度下降: { terms: ['学习率', '损失函数', '凸优化'], keywords: ['随机梯度下降', '动量法', 'Adam'] },
  监督学习: { terms: ['过拟合', '正则化', '交叉验证'], keywords: ['分类', '回归', '决策树'] },
  机器学习: { terms: ['泛化', '偏差与方差', '特征工程'], keywords: ['监督学习', '无监督学习', '强化学习'] },
  人工智能: { terms: ['图灵测试', '符号主义', '连接主义'], keywords: ['机器学习', '知识图谱', '计算机视觉'] },
  深度学习: { terms: ['神经网络', '反向传播', '激活函数'], keywords: ['卷积神经网络', '循环神经网络', 'Transformer'] },
  损失函数: { terms: ['梯度', '凸函数', '极小值'], keywords: ['均方误差', '交叉熵损失', '正则化'] },
  学习率: { terms: ['梯度', '收敛', '步长'], keywords: ['学习率衰减', '自适应优化', 'Adam'] },
  过拟合: { terms: ['泛化', '正则化', '偏差与方差'], keywords: ['交叉验证', '早停', 'Dropout'] },
  计算机: { terms: ['算法', '数据结构', '图灵机'], keywords: ['数据库', '操作系统', '计算机网络'] },
  数据库: { terms: ['事务', '索引', '范式'], keywords: ['SQL', '关系模型', 'NoSQL'] },
  操作系统: { terms: ['进程', '线程', '虚拟内存'], keywords: ['进程调度', '文件系统', '死锁'] },
  计算机网络: { terms: ['协议', '带宽', '路由'], keywords: ['TCP/IP', 'HTTP', 'DNS'] },
  软件工程: { terms: ['需求分析', '设计模式', '版本控制'], keywords: ['敏捷开发', '测试驱动', '持续集成'] },
  计算机组成原理: { terms: ['指令集', '流水线', '缓存'], keywords: ['CPU', '存储器', '总线'] },
  算法: { terms: ['时间复杂度', '空间复杂度', '递归'], keywords: ['排序', '搜索', '动态规划'] },
  数据结构: { terms: ['数组', '链表', '树'], keywords: ['栈', '队列', '哈希表'] },
};
function relatedOf(label: string): { terms: string[]; keywords: string[] } {
  return REAL_RELATED[label] ?? { terms: [], keywords: [] };
}

export function mockT6(input: T6Input): T6Output {
  const { label } = input;
  const rel = relatedOf(label);
  const termLine =
    rel.terms.length > 0
      ? `- [[term:${canonicalKeyOf(rel.terms[0])}|相关术语：${safeMarkupText(rel.terms[0])}]]：与「${label}」最常一起出现，建议先看简介再决定是否深入。`
      : `- 相关概念：与「${label}」常一起出现，建议先看简介再决定是否深入。`;
  const kwLine =
    rel.keywords.length > 0
      ? `想继续下钻就点 [[kw:${canonicalKeyOf(rel.keywords[0])}|${safeMarkupText(rel.keywords[0])}]]，或从应用角度理解 [[kw:${canonicalKeyOf(rel.keywords[1] ?? rel.keywords[0])}|${safeMarkupText(rel.keywords[1] ?? rel.keywords[0])}]]。`
      : `可以顺着「${label}」更细的概念继续下钻，或从应用角度理解它。`;
  const correctionNote =
    input.corrections && input.corrections.length > 0
      ? `\n\n> 已按用户纠错避开：${input.corrections.join('；')}`
      : '';
  const markdown = [
    `## ${label}`,
    '',
    '> 演示关卡（mock）：这段正文是离线样例，不是真实知识；关掉 mock 后由你配置的模型真实生成。',
    '',
    `想把「${label}」这关打透，先回答三件事：它解决什么问题？靠哪些前置概念？什么时候会失效？`,
    '',
    '### 关键概念',
    '',
    termLine,
    // 开头加粗标签是真实模型最常见的写法，mock 也保留一份：li 的 flex 排版曾把它压成 1 字宽竖排（2026-12-08）
    `- **定义与边界**：能用自己的话说清「${label}」是什么，并举一个反例。`,
    `- **适用条件**：知道「${label}」什么时候好用、什么时候会翻车。`,
    '',
    '### 常见误区',
    '',
    '1. 只背结论不看前提，换个场景就硬套。',
    `2. 把相邻概念混为一谈，例如把「${label}」与其近似概念当成同一件事。`,
    '3. 跳过前置直接啃进阶材料，结果每一步都似懂非懂。',
    '',
    '### 下一步',
    '',
    kwLine,
    correctionNote,
  ].join('\n');

  // 辅助理解的例子（m07570）：每个知识点都要有；mock 也给出确定性样例，
  // 三种 kind 轮换，保证 e2e 与单测能覆盖到所有展示形态。
  const exampleKind = (['analogy', 'case', 'diagram'] as const)[label.length % 3];
  const exampleTitle =
    exampleKind === 'analogy'
      ? `把「${label}」装进一个收纳盒`
      : exampleKind === 'case'
        ? `向同学讲清「${label}」`
        : `「${label}」的三步示意`;
  const exampleBody =
    exampleKind === 'analogy'
      ? '先看它装什么（解决什么问题），再看怎么用（关键步骤），最后看它装不下的东西（边界）——装不下的部分，就是相邻概念的地盘。'
      : exampleKind === 'case'
        ? '先举一个对方能立刻点头的场景，再补一个反例——他卡住的那个点，通常就是这个概念最需要讲清楚的地方。'
        : `输入 → 关键步骤（1、2、3）→ 输出 / 结果。把这三格填满，再标出最容易出错的一步，这个知识点就立住了。`;

  return {
    markdown: padMarkdown(markdown, label, 600, 1200),
    sources: [
      { title: `《${label}·示例教材章节》（mock 来源，未核实）`, type: 'textbook' },
      { title: '示例文档（mock 来源，未核实）', type: 'docs' },
    ],
    confidence: 'medium',
    disputed: false,
    // 难度（m06170）：按粒度估算，让知识树的「由易到难」在 mock 下也有真实分层
    difficulty: Math.min(5, Math.max(1, input.granularity + 2)) as T6Output['difficulty'],
    // 例子（m07570）：每个知识点都有一个辅助理解的例子
    example: { kind: exampleKind, title: exampleTitle, body: exampleBody },
  };
}

/* ---------------------------------- T7 ---------------------------------- */

export function mockT7(input: T7Input): T7Output {
  const brief = clip(`${input.label}：${input.context || '当前节点'}里的关键概念；先搞懂定义和适用条件，再决定要不要深追。`, 60);
  return { brief };
}

/* ---------------------------------- T8 ---------------------------------- */

export function mockT8(input: T8Input): T8Output {
  const { label } = input;
  const rel = relatedOf(label);
  const mechLine =
    rel.terms.length > 0
      ? `- 机制层：说明关键步骤与依赖，可参考 [[term:${canonicalKeyOf(rel.terms[0])}|${safeMarkupText(rel.terms[0])}]]。`
      : '- 机制层：说明关键步骤与依赖。';
  const boundLine =
    rel.keywords.length > 0
      ? `- 边界层：给出至少一个反例，并说明 [[kw:${canonicalKeyOf(rel.keywords[0])}|${safeMarkupText(rel.keywords[0])}]] 的局限。`
      : '- 边界层：给出至少一个反例。';
  const deepLine =
    rel.keywords.length > 1
      ? `如果还想继续深入，可以看 [[kw:${canonicalKeyOf(rel.keywords[1])}|${safeMarkupText(rel.keywords[1])}]]。`
      : '如果还想继续深入，可以结合真实子概念展开。';
  const markdown = [
    `## ${label}`,
    '',
    `> mock 模式示例内容（不是真实知识）：切到真模型后由真实 LLM 生成。`,
    '',
    `「${label}」的详细解释需要覆盖三层：定义（它是什么）、机制（它怎么起作用）、边界（什么时候不适用）。`,
    '',
    `- 定义层：用一句话说清「${label}」解决的问题。`,
    mechLine,
    boundLine,
    '',
    deepLine,
  ].join('\n');

  return {
    markdown: padMarkdown(markdown, label, 300, 600),
    sources: [{ title: `《${label}·示例教材章节》（mock 来源，未核实）`, type: 'textbook' }],
    confidence: 'medium',
  };
}

/* ---------------------------------- T9 ---------------------------------- */

/**
 * mock 模式的同义词组（只服务 mock，产品代码不依赖、也不许把它当成领域词表）：
 * 组内任一写法对上组内某个既有节点，就判 certain 别名 —— 让「LLM」能复用「大语言模型」的节点，
 * 从而在 mock 下就能演练 M7.3 的别名复用路径，不必真调 T9。
 */
const MOCK_T9_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['大语言模型', 'LLM', 'large language model', '大型语言模型'],
  ['机器学习', 'ML', 'machine learning'],
  ['人工智能', 'AI', 'artificial intelligence'],
  ['深度学习', 'DL', 'deep learning'],
  ['神经网络', 'neural network', 'neural net'],
  ['强化学习', 'RL', 'reinforcement learning'],
  ['支持向量机', 'SVM', 'support vector machine'],
  ['自然语言处理', 'NLP', 'natural language processing'],
  ['卷积神经网络', 'CNN', 'convolutional neural network'],
  ['循环神经网络', 'RNN', 'recurrent neural network'],
  ['随机梯度下降', 'SGD', 'stochastic gradient descent'],
  ['生成式预训练变换器', 'GPT', 'generative pre-trained transformer'],
  ['知识图谱', 'knowledge graph'],
  ['决策树', 'decision tree'],
  ['朴素贝叶斯', 'naive bayes'],
];

/** 标签落在哪个同义词组（返回组的归一键）；不在任何组里返回 null。 */
function mockSynonymGroupKeyOf(label: string): string | null {
  const normalized = normalizeLabel(label);
  for (const group of MOCK_T9_SYNONYM_GROUPS) {
    if (group.some((word) => normalizeLabel(word) === normalized)) return normalizeLabel(group[0]);
  }
  return null;
}

export function mockT9(input: T9Input): T9Output {
  const exact = new Map<string, string>();
  const byGroup = new Map<string, string>();
  for (const node of input.existingNodes) {
    exact.set(canonicalKeyOf(node.label), node.canonicalKey);
    exact.set(node.canonicalKey, node.canonicalKey);
    const groupKey = mockSynonymGroupKeyOf(node.label);
    if (groupKey !== null && !byGroup.has(groupKey)) byGroup.set(groupKey, node.canonicalKey);
  }
  return {
    aliases: input.newLabels.map((newLabel) => {
      const direct = exact.get(canonicalKeyOf(newLabel));
      const groupKey = direct === undefined ? mockSynonymGroupKeyOf(newLabel) : null;
      const hit = direct ?? (groupKey === null ? undefined : byGroup.get(groupKey));
      return {
        newLabel,
        existingCanonicalKey: hit ?? null,
        certain: hit !== undefined,
      };
    }),
  };
}

/* --------------------------------- T10 ---------------------------------- */

const RISK_RULES: Array<{ pattern: RegExp; type: T10Output['issues'][number]['type']; suggestion: string }> = [
  {
    pattern: /(治疗|治愈|药到病除)/u,
    type: 'factual-risk',
    suggestion: '医疗相关内容需标注「请咨询专业人士」，避免疗效承诺（OUTLINE §8）。',
  },
  {
    pattern: /(保证|一定|绝对|100%|必然)/u,
    type: 'overclaim',
    suggestion: '去掉绝对化表述，改为有条件的说法。',
  },
  {
    pattern: /(据研究|研究表明|数据显示)/u,
    type: 'missing-source',
    suggestion: '补充可核实的来源，否则改为「模型不确定」。',
  },
];

export function mockT10(input: T10Input): T10Output {
  if (input.disputed === true) {
    return {
      issues: [
        {
          type: 'factual-risk',
          span: '内容被标记为 disputed',
          suggestion: '内容存在争议，请优先核实来源（OUTLINE §8）。',
        },
      ],
      pass: false,
    };
  }
  const issues = RISK_RULES.flatMap((rule) => {
    const match = rule.pattern.exec(input.markdown);
    if (!match) return [];
    return [{ type: rule.type, span: match[0], suggestion: rule.suggestion }];
  });
  return { issues, pass: issues.length === 0 };
}

/* ---------------------------------- T11 ---------------------------------- */

/** 方向详情 mock：已知方向给真实概述；未知方向给通用模板（不拼造子方向，§6.7）。 */
const DIRECTION_DETAIL: Record<string, { overview: string; coverage: string[]; prerequisites: string[]; outcomes: string[] }> = {
  计算机: {
    overview: '计算机研究「怎么让机器可靠地替人算与存」：从硬件如何执行一条指令，到软件如何组织成大系统。值得学是因为它给所有数字产品提供底层解释力——性能、并发、存储这些问题都绕不开它。',
    coverage: ['程序如何被编译与执行', '数据如何组织与查找', '操作系统如何调度资源', '网络如何把字节送到对端', '软件如何分层与协作'],
    prerequisites: [],
    outcomes: ['能解释一个程序从源码到跑起来经历了什么', '能判断性能瓶颈大概在算力、内存还是 IO'],
  },
  人工智能: {
    overview: '人工智能研究「让机器表现出需要智能的行为」：感知、推理、学习、决策。它不是单一技术，而是一组把问题转成可计算形式的方法论；学它先分清符号主义与连接主义两条路线。',
    coverage: ['知识表示与推理', '机器学习基础', '感知（视觉/语音）', '自然语言处理', '智能体与决策'],
    prerequisites: ['计算机', '数学'],
    outcomes: ['能把一个模糊需求转成可建模的任务', '能说出某类 AI 方法的能力边界'],
  },
  机器学习: {
    overview: '机器学习研究「从数据里归纳规律而不是手写规则」：给模型一组样本与目标，让它自己调参数去拟合。核心张力是拟合与泛化——训练集表现好不算赢，没见过数据上稳才算。',
    coverage: ['监督学习与标签', '损失函数与优化', '过拟合与正则化', '模型评估与数据划分', '特征工程'],
    prerequisites: ['人工智能', '数学'],
    outcomes: ['能独立跑通一个训练-评估闭环', '能诊断过拟合/欠拟合并给出对策'],
  },
  数据库: {
    overview: '数据库研究「多人同时读写大量数据时如何又快又不错」：存储结构、索引、事务、并发控制是四根支柱。学它最大的收益是理解一致性与性能的交换条件。',
    coverage: ['关系模型与 SQL', '索引与查询优化', '事务与隔离级别', '并发控制与锁', '存储引擎与日志'],
    prerequisites: ['计算机'],
    outcomes: ['能读懂执行计划并定位慢查询', '能解释脏读/不可重复读/幻读的区别'],
  },
  数学: {
    overview: '数学研究「结构、空间、变化与数量的严格规律」：它给其他学科提供语言与证明工具。学数学的关键不是背公式，而是练「把直觉写成定义、把猜想写成证明」的肌肉。',
    coverage: ['分析（极限与连续）', '代数（结构与运算）', '几何与拓扑', '概率与统计', '离散与逻辑'],
    prerequisites: [],
    outcomes: ['能读懂并复述一个定理的证明思路', '能把实际问题抽象成数学对象'],
  },
};

export function mockT11(input: T11Input): T11Output {
  const known = DIRECTION_DETAIL[input.label];
  if (known) return { label: input.label, ...known };
  return {
    label: input.label,
    overview: '「' + input.label + '」是一个值得先看清边界再投入的方向：先搞懂它解决什么问题、和相邻方向的分界在哪，再决定要不要深入。这段是 mock 通用详情，切到真模型后会按方向给出具体说明。',
    coverage: ['核心定义与边界', '典型问题与解法套路', '常见误区与失效条件', '与相邻概念的区别'],
    prerequisites: [],
    outcomes: ['能用自己的话说清「' + input.label + '」解决什么问题', '能判断一个场景该不该用它'],
  };
}

/* ------------------------------ T12 随身问答 ----------------------------- */

/**
 * 复述用户问题前 20 字 + 当前页标签，用来验证「上下文确实进了模型」与 UI 流式。
 * 明确标注 mock，不冒充真模型内容。
 */
export function mockT12(input: T12Input): T12Output {
  const question = input.question.trim().slice(0, 20);
  const label = input.context?.nodeLabel;
  const target = label === undefined ? '当前这一页' : '「' + label + '」这一页';
  const excerptLine =
    input.context?.excerpt === undefined
      ? ''
      : '你引用的那段是「' + input.context.excerpt.trim().slice(0, 40) + '」。';
  return {
    answer:
      '（mock 回答）你问的是「' +
      question +
      '」。围绕' +
      target +
      '，先把问题缩成一个能验证的小结论，再回到正文里找对应段落。' +
      excerptLine +
      'mock 模式不联网；接上真实模型（T12）后这里会换成带页面引用的具体回答。',
    suggestions: ['这页我该先看哪一段？'],
    usedContext: label !== undefined,
    disputed: false,
  };
}

/* ------------------------------ 统一分发 -------------------------------- */

/**
 * 任务 → 确定性假数据。input 已由网关按 contracts 校验过，这里的断言是安全的。
 */
export function buildMockOutput(task: LlmTaskId, input: unknown): unknown {
  switch (task) {
    case 'T1':
      return mockT1(input as T1Input);
    case 'T2':
      return mockT2(input as T2Input);
    case 'T3':
      return mockT3(input as T3Input);
    case 'T4':
      return mockT4(input as T4Input);
    case 'T5':
      return mockT5(input as T5Input);
    case 'T6':
      return mockT6(input as T6Input);
    case 'T7':
      return mockT7(input as T7Input);
    case 'T8':
      return mockT8(input as T8Input);
    case 'T9':
      return mockT9(input as T9Input);
    case 'T10':
      return mockT10(input as T10Input);
    case 'T11':
      return mockT11(input as T11Input);
    case 'T12':
      return mockT12(input as T12Input);
    default: {
      const exhaustive: never = task;
      throw new Error(`未实现的 mock 任务：${String(exhaustive)}`);
    }
  }
}
