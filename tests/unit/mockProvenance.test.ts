import { describe, expect, it } from 'vitest';
import { looksLikeMockText } from '@/services/llm/mock/markers';
import { isMockContent } from '@/services/nodeContent';
import { buildQuestionBank, collectQuizGaps } from '@/services/quizPortrait';
import type { NodeContent, QuizItem, QuizSession } from '@/types';

/**
 * mock 内容溯源（2026-12-08 用户反馈：关掉 mock 后仍看到 mock 专有文案）。
 * 两层判定：新数据看显式 mock 标记；历史数据（加标记前落库）按 fixtures 文案指纹兜底。
 */

function item(id: string, prompt: string, explanation: string): QuizItem {
  return {
    id,
    difficulty: 3,
    type: 'mcq',
    targetCanonicalKey: 'k1',
    prompt,
    options: ['A', 'B', 'C', 'D'],
    answer: 'A',
    explanation,
    result: { verdict: 'wrong', userAnswer: 'B', confidence: 0.6, kind: 'answer' },
  };
}

function session(id: string, items: QuizItem[], mock?: boolean): QuizSession {
  return {
    id,
    entryPath: 'direct',
    directionNodeId: 'dir-1',
    items,
    currentDifficulty: 3,
    status: 'finished',
    ...(mock === undefined ? {} : { mock }),
  };
}

const MOCK_ITEM = item('q-mock', '题（mock）', '示例题（mock）：解析');
const REAL_ITEM = item('q-real', '真实题', '真实解析');

describe('mock 文案指纹（markers）', () => {
  it('命中 fixtures 的四种标记', () => {
    expect(looksLikeMockText('演示关卡（mock）：这段正文是离线样例')).toBe(true);
    expect(looksLikeMockText('示例题（mock）：先定义后细节')).toBe(true);
    expect(looksLikeMockText('示例判分（mock）：看三要素')).toBe(true);
    expect(looksLikeMockText('《算法·示例教材章节》（mock 来源，未核实）')).toBe(true);
  });
  it('真实文本与非字符串不误判', () => {
    expect(looksLikeMockText('真实正文，没有任何标记', undefined, null, 42)).toBe(false);
    expect(looksLikeMockText()).toBe(false);
  });
});

describe('isMockContent：正文本体溯源', () => {
  const base = { sources: [], confidence: 'medium' as const, cachedAt: 1 };
  it('显式 mock 标记直接判定', () => {
    expect(isMockContent({ ...base, markdown: '随便什么正文', mock: true })).toBe(true);
  });
  it('历史数据（无标记）按正文指纹识别', () => {
    expect(isMockContent({ ...base, markdown: '> 演示关卡（mock）：这段正文是离线样例' })).toBe(true);
  });
  it('真实正文不算 mock；undefined 安全', () => {
    expect(isMockContent({ ...base, markdown: '真实正文' })).toBe(false);
    expect(isMockContent(undefined)).toBe(false);
    expect(isMockContent(null)).toBe(false);
  });
});

describe('题库/错点按 mock 过滤（BankOptions.mockMode）', () => {
  const sessions: Record<string, QuizSession> = {
    's-mock-flag': session('s-mock-flag', [MOCK_ITEM], true),
    's-mock-legacy': session('s-mock-legacy', [MOCK_ITEM]),
    's-real': session('s-real', [REAL_ITEM]),
  };

  it('真模型模式（mockMode=false）不展示 mock 会话（含历史无标记数据）', () => {
    const { all, errors } = buildQuestionBank(sessions, { mockMode: false });
    expect(all.map((q) => q.sessionId)).toEqual(['s-real']);
    expect(errors.map((e) => e.sessionId)).toEqual(['s-real']);
    const gaps = collectQuizGaps(sessions, { mockMode: false });
    expect([...gaps.keys()]).toEqual(['k1']);
    expect(gaps.get('k1')?.count).toBe(1);
  });

  it('mock 模式或不传 options 时全都展示', () => {
    expect(buildQuestionBank(sessions, { mockMode: true }).all).toHaveLength(3);
    expect(buildQuestionBank(sessions).all).toHaveLength(3);
    expect(collectQuizGaps(sessions).get('k1')?.count).toBe(3);
  });

  it('显式 mock=false 的真实会话照常保留', () => {
    const only = { 's-real': session('s-real', [REAL_ITEM], false) };
    expect(buildQuestionBank(only, { mockMode: false }).all).toHaveLength(1);
  });
});

describe('NodeContent 类型允许 mock 标记（additive optional）', () => {
  it('带 mock 的正文可赋值给 NodeContent', () => {
    const content: NodeContent = { markdown: 'x', sources: [], confidence: 'low', cachedAt: 0, mock: true };
    expect(content.mock).toBe(true);
  });
});
