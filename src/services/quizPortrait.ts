/**
 * 错点分析 + 知识画像（m01747）：纯函数，只读会话与报告，不写任何 store。
 * 画像口径：强项=understood/applied；欠缺=blurry/confused 或出现过 wrong/dont-know；未测=unknown 且无作答。
 */
import { looksLikeMockText } from '@/services/llm/mock/markers';
import type { BoundaryReport, QuizItem, QuizSession } from '@/types';

export interface ErrorPoint {
  sessionId: string;
  itemId: string;
  conceptKey: string;
  difficulty: number;
  type: QuizItem['type'];
  prompt: string;
  /** 用户提交的答案；「不会」时为 '不会'。 */
  userAnswer: string;
  kind: 'answer' | 'dont-know';
  verdict: 'partial' | 'wrong';
  correctAnswer: string;
  explanation: string;
}

export function buildErrorAnalysis(session: QuizSession): ErrorPoint[] {
  const points: ErrorPoint[] = [];
  for (const item of session.items) {
    const result = item.result;
    if (result === undefined || result.verdict === 'correct') continue;
    points.push({
      sessionId: session.id,
      itemId: item.id,
      conceptKey: item.targetCanonicalKey,
      difficulty: item.difficulty,
      type: item.type,
      prompt: item.prompt,
      userAnswer: result.userAnswer,
      kind: result.kind === 'dont-know' ? 'dont-know' : 'answer',
      verdict: result.verdict === 'partial' ? 'partial' : 'wrong',
      correctAnswer: item.type === 'true-false' ? (item.answer === 'true' ? '正确' : '错误') : item.answer,
      explanation: item.explanation,
    });
  }
  return points;
}

export interface PortraitWindow {
  count: number;
  correct: number;
  wrong: number;
  dontKnow: number;
  skipped: number;
}

export interface KnowledgePortrait {
  strengths: string[];
  gaps: string[];
  untested: string[];
  window: PortraitWindow;
  summary: string;
}

/** 末几题窗口（默认 5）：用户要的「最后几道题加在一起」的画像输入。 */
export function lastWindow(session: QuizSession, size = 5): PortraitWindow {
  const answered = session.items.filter((item) => item.result !== undefined);
  const windowItems = answered.slice(-size);
  const skipped = session.items.filter((item) => item.skipped === true).length;
  let correct = 0;
  let wrong = 0;
  let dontKnow = 0;
  for (const item of windowItems) {
    const result = item.result;
    if (result === undefined) continue;
    if (result.kind === 'dont-know') dontKnow += 1;
    else if (result.verdict === 'correct') correct += 1;
    else wrong += 1;
  }
  return { count: windowItems.length, correct, wrong, dontKnow, skipped };
}

export function buildKnowledgePortrait(session: QuizSession, report?: BoundaryReport): KnowledgePortrait {
  const errors = buildErrorAnalysis(session);
  const errorKeys = new Set(errors.map((point) => point.conceptKey));
  const strengths: string[] = [];
  const gaps: string[] = [];
  const untested: string[] = [];
  const seen = new Set<string>();
  for (const concept of report?.perConcept ?? []) {
    seen.add(concept.canonicalKey);
    if (concept.mastery === 'understood' || concept.mastery === 'applied') strengths.push(concept.canonicalKey);
    else if (concept.mastery === 'blurry' || concept.mastery === 'confused' || errorKeys.has(concept.canonicalKey)) gaps.push(concept.canonicalKey);
    else untested.push(concept.canonicalKey);
  }
  for (const key of errorKeys) if (!seen.has(key)) gaps.push(key);
  const window = lastWindow(session);
  const parts: string[] = [];
  parts.push('末 ' + window.count + ' 题：对 ' + window.correct + ' / 错 ' + window.wrong + ' / 不会 ' + window.dontKnow + (window.skipped > 0 ? ' / 跳过 ' + window.skipped : ''));
  if (gaps.length > 0) parts.push('欠缺集中在 ' + gaps.length + ' 个概念，学习时会挂「自测错点」标识');
  if (strengths.length > 0) parts.push(strengths.length + ' 个概念已稳，可以直接往下钻');
  if (gaps.length === 0 && strengths.length === 0) parts.push('样本还太少，先别下结论');
  return { strengths, gaps, untested, window, summary: parts.join('；') + '。' };
}

/** 本地题库（m01858）：所有出过的题都在测量会话里持久化；错题本免费重练不烧 token。 */
export interface SavedQuestion {
  sessionId: string;
  item: QuizItem;
}

export interface BankOptions {
  /** true = 当前是 mock 模式；false（真模型）时不把 mock 时期生成的题/解析混进来。 */
  mockMode?: boolean;
}

/**
 * 这场测量是不是 mock 期间产生的。
 * 新数据看 `session.mock`；历史数据（加标记前落库）按题目文案指纹兜底识别。
 */
function isMockSession(session: QuizSession): boolean {
  if (session.mock === true) return true;
  return session.items.some((item) => looksLikeMockText(item.prompt, item.explanation));
}

export function buildQuestionBank(sessions: Record<string, QuizSession>, options: BankOptions = {}): { errors: ErrorPoint[]; all: SavedQuestion[] } {
  const errors: ErrorPoint[] = [];
  const all: SavedQuestion[] = [];
  for (const session of Object.values(sessions)) {
    // 关掉 mock 后，mock 时期生成的题目/解析属于「演示内容」，不再展示（2026-12-08 用户反馈）
    if (options.mockMode === false && isMockSession(session)) continue;
    errors.push(...buildErrorAnalysis(session));
    for (const item of session.items) all.push({ sessionId: session.id, item });
  }
  return { errors, all };
}

export interface QuizGap {
  count: number;
  sessionId: string;
  last?: ErrorPoint;
}

/** 跨会话收集「自测欠缺」概念：学习页/知识树挂特殊标识用（m01747）。 */
export function collectQuizGaps(sessions: Record<string, QuizSession>, options: BankOptions = {}): Map<string, QuizGap> {
  const gaps = new Map<string, QuizGap>();
  for (const session of Object.values(sessions)) {
    if (options.mockMode === false && isMockSession(session)) continue;
    for (const point of buildErrorAnalysis(session)) {
      const existing = gaps.get(point.conceptKey);
      if (existing === undefined) gaps.set(point.conceptKey, { count: 1, sessionId: session.id, last: point });
      else {
        existing.count += 1;
        existing.sessionId = session.id;
        existing.last = point;
      }
    }
  }
  return gaps;
}
