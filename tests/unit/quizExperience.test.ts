import { describe, expect, it } from 'vitest';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { mockT3 } from '@/services/llm/mock/fixtures';
import { QuizEngine, startQuiz, type QuizLlm } from '@/services/quizEngine';
import { buildErrorAnalysis, buildKnowledgePortrait, buildQuestionBank, collectQuizGaps, lastWindow } from '@/services/quizPortrait';
import { zQuizSession } from '@/types/schemas';
import type { QuizItem, QuizSession } from '@/types';

const CORRECT = '正确选项';

class McqLlm implements QuizLlm {
  seq = 0;
  async run(task: 'T3' | 'T4', input: unknown): Promise<{ output: unknown }> {
    if (task === 'T4') return { output: { verdict: 'correct', confidence: 0.8, feedback: 'ok' } };
    this.seq += 1;
    const payload = input as { difficulty: QuizItem['difficulty']; targetConcept: string };
    const item: QuizItem = {
      id: 'q' + this.seq,
      difficulty: payload.difficulty,
      type: 'mcq',
      targetCanonicalKey: canonicalKeyOf(payload.targetConcept),
      prompt: '题 ' + this.seq,
      options: [CORRECT, '干扰1', '干扰2', '干扰3'],
      answer: CORRECT,
      explanation: '解析 ' + this.seq,
    };
    return { output: item };
  }
}

function engine(llm: McqLlm) {
  return startQuiz(
    { direction: '机器学习', entryPath: 'direct', directionNodeId: 'dir-1' },
    { llm, maxQuestions: 8, now: () => 1_700_000_000_000, resolveConceptNode: ({ label }) => 'node-' + canonicalKeyOf(label) },
  );
}

describe('不会 / 跳过（m01747）', () => {
  it('不会：按答错记证据但 kind=dont-know，计入已答', async () => {
    const llm = new McqLlm();
    const e = engine(llm);
    await e.next();
    const thetaBefore = e.thetaUser;
    const outcome = await e.dontKnow();
    expect(outcome.verdict).toBe('wrong');
    expect(outcome.item.result?.kind).toBe('dont-know');
    expect(outcome.item.result?.userAnswer).toBe('不会');
    expect(e.answeredCount).toBe(1);
    expect(e.thetaUser).toBeLessThan(thetaBefore);
  });
  it('跳过：不记分、不计已答、θ 不变，下一题照常出', async () => {
    const llm = new McqLlm();
    const e = engine(llm);
    const first = await e.next();
    const thetaBefore = e.thetaUser;
    e.skip();
    expect(e.answeredCount).toBe(0);
    expect(e.thetaUser).toBe(thetaBefore);
    expect(e.quizSession.items[0]?.skipped).toBe(true);
    const second = await e.next();
    expect(second.id).not.toBe(first.id);
  });
});

describe('中途离开续测（m01751）', () => {
  it('活跃会话带 runtime 快照；resume 恢复已答数/θ/难度', async () => {
    const llm = new McqLlm();
    const e = engine(llm);
    await e.next();
    await e.answer(CORRECT);
    await e.next();
    await e.answer('干扰1');
    const snapshot = e.quizSession;
    expect(snapshot.status).toBe('active');
    expect(snapshot.runtime).toBeDefined();
    const llm2 = new McqLlm();
    llm2.seq = 100; // 续测后新题 id 不与旧题撞（真实网关按 history 编号）
    const resumed = QuizEngine.resume(snapshot, { llm: llm2, maxQuestions: 8, now: () => 1_700_000_000_000, resolveConceptNode: ({ label }) => 'node-' + canonicalKeyOf(label) });
    expect(resumed.answeredCount).toBe(2);
    expect(resumed.thetaUser).toBeCloseTo(e.thetaUser, 6);
    expect(resumed.currentDifficulty).toBe(e.currentDifficulty);
    const next = await resumed.next();
    expect(next.id).not.toBe(snapshot.items[0]?.id);
  });
  it('待答题未作答时离开：resume 恢复同一道待答题', async () => {
    const llm = new McqLlm();
    const e = engine(llm);
    const pending = await e.next();
    const resumed = QuizEngine.resume(e.quizSession, { llm: new McqLlm(), maxQuestions: 8, resolveConceptNode: ({ label }) => 'node-' + canonicalKeyOf(label) });
    expect(resumed.pendingItem?.id).toBe(pending.id);
    expect(resumed.answeredCount).toBe(0);
  });
  it('旧导出（无 runtime）仍能解析', () => {
    const legacy = { id: 's1', entryPath: 'direct', directionNodeId: 'd1', items: [], currentDifficulty: 2, status: 'finished' };
    expect(zQuizSession.parse(legacy).runtime).toBeUndefined();
  });
});

describe('mock 选项位置分散（「所有答案都是A」修复）', () => {
  it('mcq 正确项位置不再恒为 0', () => {
    const indices = new Set<number>();
    for (let history = 0; history < 30; history += 3) {
      for (const concept of ['机器学习', '数据库', '操作系统', '线性代数']) {
        const item = mockT3({ direction: '计算机', targetConcept: concept, difficulty: 2, ability: 2, history: Array.from({ length: history }, (_, i) => ({ id: 'h' + i, difficulty: 2, type: 'mcq' as const })), testedConcepts: [] });
        if (item.type !== 'mcq') continue;
        indices.add((item.options ?? []).indexOf(item.answer));
      }
    }
    expect(indices.size).toBeGreaterThan(1);
    expect([...indices].every((i) => i === 0)).toBe(false);
  });
  it('同一题同一概念洗牌可复现', () => {
    const input = { direction: '计算机', targetConcept: '机器学习', difficulty: 2 as const, ability: 2 as const, history: [], testedConcepts: [] };
    const a = mockT3(input);
    const b = mockT3(input);
    expect(a.options).toEqual(b.options);
  });
});

describe('错点分析 + 知识画像', () => {
  const session: QuizSession = {
    id: 's-report',
    entryPath: 'direct',
    directionNodeId: 'd1',
    currentDifficulty: 2,
    status: 'finished',
    items: [
      { id: 'i1', difficulty: 2, type: 'mcq', targetCanonicalKey: 'a', prompt: 'p1', options: [CORRECT, 'x', 'y', 'z'], answer: CORRECT, explanation: 'e1', result: { verdict: 'correct', userAnswer: CORRECT, confidence: 0.9 } },
      { id: 'i2', difficulty: 2, type: 'mcq', targetCanonicalKey: 'b', prompt: 'p2', options: [CORRECT, 'x', 'y', 'z'], answer: CORRECT, explanation: 'e2', result: { verdict: 'wrong', userAnswer: 'x', confidence: 0.9 } },
      { id: 'i3', difficulty: 1, type: 'mcq', targetCanonicalKey: 'b', prompt: 'p3', options: [CORRECT, 'x', 'y', 'z'], answer: CORRECT, explanation: 'e3', result: { verdict: 'wrong', userAnswer: '不会', confidence: 1, kind: 'dont-know' } },
      { id: 'i4', difficulty: 2, type: 'mcq', targetCanonicalKey: 'c', prompt: 'p4', options: [CORRECT, 'x', 'y', 'z'], answer: CORRECT, explanation: 'e4', skipped: true },
    ],
    boundary: {
      perConcept: [
        { canonicalKey: 'a', mastery: 'understood', confidence: 0.8 },
        { canonicalKey: 'b', mastery: 'confused', confidence: 0.2 },
        { canonicalKey: 'c', mastery: 'unknown', confidence: 0.5 },
      ],
      suggestedEntryNodeIds: ['n-b'],
      overallLevel: '入门',
      questionsAnswered: 3,
    },
  };
  it('错点只列 wrong/partial/dont-know，跳过不算', () => {
    const errors = buildErrorAnalysis(session);
    expect(errors.map((e) => e.itemId)).toEqual(['i2', 'i3']);
    expect(errors[1]?.kind).toBe('dont-know');
    expect(errors[0]?.correctAnswer).toBe(CORRECT);
  });
  it('末几题窗口统计正确/错/不会/跳过', () => {
    const w = lastWindow(session, 5);
    expect(w).toEqual({ count: 3, correct: 1, wrong: 1, dontKnow: 1, skipped: 1 });
  });
  it('画像：强项/欠缺/未测分组 + 教练腔摘要', () => {
    const portrait = buildKnowledgePortrait(session, session.boundary);
    expect(portrait.strengths).toEqual(['a']);
    expect(portrait.gaps).toEqual(['b']);
    expect(portrait.untested).toEqual(['c']);
    expect(portrait.summary).toContain('末 3 题');
  });
  it('跨会话收集欠缺概念供学习页标识', () => {
    const gaps = collectQuizGaps({ [session.id]: session });
    expect(gaps.get('b')?.count).toBe(2);
    expect(gaps.get('b')?.last?.itemId).toBe('i3');
    expect(gaps.get('a')).toBeUndefined();
  });
});

describe('本地题库与错题本（m01858）', () => {
  it('buildQuestionBank：错题带 sessionId，题库含全部出过的题（含跳过）', async () => {
    const llm = new McqLlm();
    const e = engine(llm);
    await e.next();
    await e.dontKnow();
    await e.next();
    e.skip();
    const session = e.quizSession;
    const bank = buildQuestionBank({ [session.id]: session });
    expect(bank.all.length).toBe(session.items.length);
    expect(bank.errors.length).toBe(1);
    expect(bank.errors[0]?.sessionId).toBe(session.id);
    expect(bank.all.some((q) => q.item.skipped === true)).toBe(true);
  });
});

describe('token 记账跨刷新（m01858）', () => {
  it('node/单测环境不写 localStorage；totals 累计、reset 清零', async () => {
    const { CostLedger } = await import('@/services/llm/cost');
    const ledger = new CostLedger();
    ledger.reset();
    ledger.record({ task: 'T3', model: 'mock', promptTokens: 100, completionTokens: 40, durationMs: 5, cacheHit: false, mock: true });
    ledger.record({ task: 'T6', model: 'mock', promptTokens: 10, completionTokens: 0, durationMs: 1, cacheHit: true, mock: true });
    expect(ledger.totals()).toEqual({ calls: 2, cacheHits: 1, failedCalls: 0, promptTokens: 110, completionTokens: 40 });
    ledger.reset();
    expect(ledger.totals().calls).toBe(0);
  });
});
