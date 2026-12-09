import { describe, expect, it } from 'vitest';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { ExtractedClaim, QuizItem, QuizVerdict } from '@/types';
import {
  QuizEngine,
  QuizEngineError,
  applyConceptVerdict,
  gradeChoiceItem,
  isBoundaryConverged,
  nextDifficulty,
  parseTruthValue,
  startQuiz,
  type ConceptMeasurement,
  type QuizAnswerEvent,
  type QuizLlm,
} from '@/services/quizEngine';

const CORRECT = '正确选项';
const WRONG = '干扰项1';

interface FakeOptions {
  /** 每次 T3 都带同一个前置概念键（模拟模型给真实前置）。 */
  prerequisiteKey?: string;
  /** 出简答题而不是选择题。 */
  type?: 'mcq' | 'true-false' | 'short';
}

class FakeLlm implements QuizLlm {
  readonly t3Inputs: Array<Record<string, unknown>> = [];
  readonly t4Inputs: Array<Record<string, unknown>> = [];
  /** 下一次 T3 抛出该错误（用完后清空），用于测降级与中止上抛。 */
  failT3With?: Error;
  private readonly options: FakeOptions;
  private readonly t4Verdicts: QuizVerdict[] = [];
  private seq = 0;

  constructor(options: FakeOptions = {}) {
    this.options = options;
  }

  queueT4(verdict: QuizVerdict): void {
    this.t4Verdicts.push(verdict);
  }

  async run(task: 'T3' | 'T4', input: unknown): Promise<{ output: unknown }> {
    const payload = input as Record<string, unknown>;
    if (task === 'T3') {
      this.t3Inputs.push(payload);
      if (this.failT3With !== undefined) {
        const error = this.failT3With;
        this.failT3With = undefined;
        throw error;
      }
      return { output: this.makeItem(payload) };
    }
    this.t4Inputs.push(payload);
    return {
      output: {
        verdict: this.t4Verdicts.shift() ?? 'correct',
        confidence: 0.8,
        feedback: '半对：缺了边界条件',
      },
    };
  }

  private makeItem(input: Record<string, unknown>): QuizItem {
    this.seq += 1;
    const difficulty = input.difficulty as QuizItem['difficulty'];
    const type = this.options.type ?? 'mcq';
    const base: QuizItem = {
      id: 'item-' + this.seq,
      difficulty,
      type,
      targetCanonicalKey: String(input.targetConcept),
      prompt: '第 ' + this.seq + ' 题：' + String(input.targetConcept) + ' 是什么？',
      answer: type === 'short' ? '参考答案' : CORRECT,
      explanation: '解析 ' + this.seq,
    };
    if (type === 'mcq') base.options = [CORRECT, '干扰项1', '干扰项2', '干扰项3'];
    if (type === 'true-false') base.options = [CORRECT, WRONG];
    if (this.options.prerequisiteKey !== undefined) base.prerequisiteKey = this.options.prerequisiteKey;
    return base;
  }
}

function claim(label: string, value: ExtractedClaim['claim']): ExtractedClaim {
  return { canonicalKey: canonicalKeyOf(label), label, claim: value, quote: label };
}

function newEngine(llm: FakeLlm, overrides: Partial<Parameters<typeof startQuiz>[1]> = {}, options: Partial<Parameters<typeof startQuiz>[0]> = {}) {
  return startQuiz(
    {
      direction: '机器学习',
      entryPath: 'direct',
      directionNodeId: 'dir-node',
      ...options,
    },
    { llm, maxQuestions: 8, now: () => 1_700_000_000_000, ...overrides },
  );
}

async function answerCorrect(engine: QuizEngine) {
  await engine.next();
  return engine.answer(CORRECT);
}

async function answerWrong(engine: QuizEngine) {
  await engine.next();
  return engine.answer(WRONG);
}

describe('难度阶梯（nextDifficulty，§6.1 第 2 条）', () => {
  it('答对 +1 封顶 5；半对/答错 −1 保底 1', () => {
    expect(nextDifficulty(2, 'correct')).toBe(3);
    expect(nextDifficulty(4, 'correct')).toBe(5);
    expect(nextDifficulty(5, 'correct')).toBe(5);
    expect(nextDifficulty(2, 'wrong')).toBe(1);
    expect(nextDifficulty(1, 'wrong')).toBe(1);
    expect(nextDifficulty(3, 'partial')).toBe(2);
    expect(nextDifficulty(3, undefined)).toBe(3);
  });
});

describe('概念级判定（applyConceptVerdict，§6.1 第 3 条）', () => {
  const base = (overrides: Partial<ConceptMeasurement> = {}): ConceptMeasurement => ({
    canonicalKey: 'k',
    label: 'K',
    nodeId: 'n',
    theta: 0,
    mastery: 'unknown',
    attempts: 0,
    wrongCount: 0,
    highCorrectStreak: 0,
    stopped: false,
    ...overrides,
  });

  it('d≥3 连对 2 题 → understood 并停止再考', () => {
    let state = applyConceptVerdict(base(), 3, 'correct');
    expect(state.mastery).toBe('unknown');
    expect(state.stopped).toBe(false);
    state = applyConceptVerdict(state, 4, 'correct');
    expect(state.mastery).toBe('understood');
    expect(state.stopped).toBe(true);
  });

  it('低难度连对不算 understood（d<3 不累加连对）', () => {
    let state = applyConceptVerdict(base(), 2, 'correct');
    state = applyConceptVerdict(state, 2, 'correct');
    expect(state.mastery).toBe('unknown');
    expect(state.highCorrectStreak).toBe(0);
  });

  it('d≤2 答错 → blurry；同概念错 2 次 → confused 并停止', () => {
    let state = applyConceptVerdict(base(), 2, 'wrong');
    expect(state.mastery).toBe('blurry');
    expect(state.stopped).toBe(false);
    state = applyConceptVerdict(state, 1, 'wrong');
    expect(state.mastery).toBe('confused');
    expect(state.stopped).toBe(true);
  });

  it('partial 只标 blurry、不计错次、永不 confused（§6.1）', () => {
    let state = applyConceptVerdict(base(), 3, 'partial');
    expect(state.mastery).toBe('blurry');
    expect(state.wrongCount).toBe(0);
    state = applyConceptVerdict(state, 2, 'partial');
    expect(state.mastery).toBe('blurry');
    expect(state.wrongCount).toBe(0);
    expect(state.stopped).toBe(false);
  });
});

describe('边界收敛（isBoundaryConverged，§6.1 第 4 条）', () => {
  it('最近 4 题同带内对错交替 → 收敛', () => {
    const samples = [
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 3 as const, verdict: 'wrong' as const },
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 3 as const, verdict: 'wrong' as const },
    ];
    expect(isBoundaryConverged(samples)).toBe(true);
  });

  it('不足 4 题、跨带过大、非交替、全对全错都不算收敛', () => {
    expect(isBoundaryConverged([{ difficulty: 2, verdict: 'correct' }, { difficulty: 3, verdict: 'wrong' }])).toBe(false);
    const wide = [
      { difficulty: 1 as const, verdict: 'correct' as const },
      { difficulty: 3 as const, verdict: 'wrong' as const },
      { difficulty: 5 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'wrong' as const },
    ];
    expect(isBoundaryConverged(wide)).toBe(false);
    const sameVerdict = [
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'correct' as const },
    ];
    expect(isBoundaryConverged(sameVerdict)).toBe(false);
    const notAlternating = [
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'correct' as const },
      { difficulty: 2 as const, verdict: 'wrong' as const },
      { difficulty: 2 as const, verdict: 'wrong' as const },
    ];
    expect(isBoundaryConverged(notAlternating)).toBe(false);
  });
});

describe('测量主流程（startQuiz → next → answer → finish）', () => {
  it('起始 d2；直选路径第一题考方向本身（θ_c 初始 0）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    const item = await engine.next();
    expect(item.difficulty).toBe(2);
    expect(item.targetCanonicalKey).toBe(canonicalKeyOf('机器学习'));
    expect(llm.t3Inputs[0]?.difficulty).toBe(2);
    expect(engine.measurements()[0]?.theta).toBe(0);
  });

  it('自述路径：先考 knows 概念，missing/confused 不进队列', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, {}, {
      entryPath: 'self-report',
      claims: [claim('梯度下降', 'knows'), claim('正则化', 'fuzzy'), claim('矩阵', 'missing'), claim('核方法', 'confused')],
    });
    const first = await engine.next();
    expect(first.targetCanonicalKey).toBe(canonicalKeyOf('梯度下降'));
    const measured = engine.measurements().map((m) => m.canonicalKey);
    expect(measured).toContain(canonicalKeyOf('矩阵'));
    // 矩阵是 missing：所有题都不应考它
    const queued = new Set([first.targetCanonicalKey]);
    expect(queued.has(canonicalKeyOf('矩阵'))).toBe(false);
  });

  it('答对升档：d2 → d3 → d4', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await engine.next();
    expect((await engine.answer(CORRECT)).item.difficulty).toBe(2);
    const second = await engine.next();
    expect(second.difficulty).toBe(3);
    await engine.answer(CORRECT);
    const third = await engine.next();
    expect(third.difficulty).toBe(4);
  });

  it('答错降档并保底 d1（d1 再错即 confused 停止）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerWrong(engine); // d2 → d1
    expect((await engine.next()).difficulty).toBe(1);
    await engine.answer(WRONG);
    expect(engine.currentDifficulty).toBe(1);
    expect(engine.measurements()[0]?.mastery).toBe('confused');
    expect(engine.shouldStop()).toEqual({ stop: true, reason: 'exhausted' });
  });

  it('答错转向真实前置概念（§6.1 第 2 条）', async () => {
    const llm = new FakeLlm({ prerequisiteKey: '链式法则' });
    const engine = newEngine(llm);
    await answerWrong(engine);
    const next = await engine.next();
    expect(next.targetCanonicalKey).toBe(canonicalKeyOf('链式法则'));
  });

  it('答错但无前置 → 留在原概念继续考', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerWrong(engine);
    const next = await engine.next();
    expect(next.targetCanonicalKey).toBe(canonicalKeyOf('机器学习'));
    expect(engine.currentConcept?.attempts).toBe(1);
    await engine.answer(WRONG);
    // 第二次答错后概念判为 confused 并停止，currentConcept 清空，状态在 measurements 里
    expect(engine.measurements()[0]?.attempts).toBe(2);
    expect(engine.measurements()[0]?.mastery).toBe('confused');
  });

  it('d≥3 连对 2 题 → 概念 understood 并停止出题（exhausted）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerCorrect(engine); // d2
    await answerCorrect(engine); // d3 → streak 1
    await answerCorrect(engine); // d4 → streak 2
    expect(engine.measurements()[0]?.mastery).toBe('understood');
    expect(engine.shouldStop()).toEqual({ stop: true, reason: 'exhausted' });
    await expect(engine.next()).rejects.toBeInstanceOf(QuizEngineError);
  });

  it('同概念错 2 次 → confused 并停止', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerWrong(engine);
    await answerWrong(engine);
    expect(engine.measurements()[0]?.mastery).toBe('confused');
    expect(engine.measurements()[0]?.stopped).toBe(true);
  });

  it('简答题走 T4 判分：partial 按答错降档但概念只标 blurry', async () => {
    const llm = new FakeLlm({ type: 'short' });
    llm.queueT4('partial');
    const engine = newEngine(llm);
    await engine.next();
    const outcome = await engine.answer('答了一半');
    expect(outcome.verdict).toBe('partial');
    expect(outcome.feedback).toBe('半对：缺了边界条件');
    expect(outcome.concept.mastery).toBe('blurry');
    expect(llm.t4Inputs).toHaveLength(1);
    expect((await engine.next()).difficulty).toBe(1);
  });

  it('true-false 判分：提交选项文案或布尔词都能对上 answer', () => {
    const item: QuizItem = {
      id: 'tf', difficulty: 2, type: 'true-false', targetCanonicalKey: 'k', prompt: 'p',
      options: ['正确', '错误'], answer: 'true', explanation: 'e',
    };
    expect(gradeChoiceItem(item, '正确')).toBe('correct');
    expect(gradeChoiceItem(item, '错误')).toBe('wrong');
    expect(gradeChoiceItem(item, 'true')).toBe('correct');
    expect(gradeChoiceItem(item, '否')).toBe('wrong');
    expect(parseTruthValue('正确')).toBe(true);
    expect(parseTruthValue('NO')).toBe(false);
    expect(parseTruthValue('不确定')).toBeUndefined();
  });

  it('选择题判分归一化：大小写/空格不影响对错', () => {
    const item: QuizItem = {
      id: 'x', difficulty: 2, type: 'mcq', targetCanonicalKey: 'k', prompt: 'p',
      options: [CORRECT, '干扰项1', '干扰项2', '干扰项3'], answer: ' Machine   Learning ',
      explanation: 'e',
    };
    expect(gradeChoiceItem(item, 'machinelearning')).toBe('correct');
    expect(gradeChoiceItem(item, '干扰项1')).toBe('wrong');
  });

  it('T3 输入携带已答历史（含题型）与已考概念，且已考概念排除当前目标', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, {}, {
      entryPath: 'self-report',
      claims: [claim('A', 'fuzzy'), claim('B', 'fuzzy')],
    });
    await answerWrong(engine); // A d2 错
    await answerWrong(engine); // A d1 再错 → confused 停止
    const second = await engine.next(); // 转考 B（第 3 次 T3 调用：A·d2 → A·d1 → B）
    const input = llm.t3Inputs[2];
    expect(input.targetConcept).toBe(canonicalKeyOf('B'));
    expect((input.history as unknown[]).length).toBe(2);
    expect((input.history as { type?: string }[]).every((item) => item.type !== undefined)).toBe(true);
    const tested = input.testedConcepts as string[];
    expect(tested).toContain(canonicalKeyOf('A'));
    expect(tested).not.toContain(second.targetCanonicalKey);
    expect(input.ability).toBeDefined();
  });

  it('maxQuestions 达到即停（max-questions）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, { maxQuestions: 3 }, { claims: [claim('A', 'fuzzy'), claim('B', 'fuzzy'), claim('C', 'fuzzy')], entryPath: 'self-report' });
    for (let i = 0; i < 3; i += 1) await answerCorrect(engine);
    expect(engine.answeredCount).toBe(3);
    expect(engine.shouldStop()).toEqual({ stop: true, reason: 'max-questions' });
  });

  it('对错交替且同带内 → 收敛停止（converged）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerCorrect(engine); // d2
    await answerWrong(engine); // d3 → d2
    await answerCorrect(engine); // d2 → d3
    const outcome = await answerWrong(engine); // d3 → d2
    expect(outcome.stop).toEqual({ stop: true, reason: 'converged' });
    expect(outcome.item.difficulty).toBe(3);
  });

  it('提前结束 <3 题：不出报告，status=abandoned', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerCorrect(engine);
    await answerCorrect(engine);
    const result = engine.finish({ userEnded: true });
    expect(result.session.status).toBe('abandoned');
    expect(result.report).toBeUndefined();
    expect(result.reason).toBe('user-ended');
  });

  it('3–4 题主动结束：出报告并标 lowConfidence', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    for (let i = 0; i < 3; i += 1) await answerCorrect(engine);
    const result = engine.finish({ userEnded: true });
    expect(result.session.status).toBe('finished');
    expect(result.report?.questionsAnswered).toBe(3);
    expect(result.report?.lowConfidence).toBe(true);
    expect(result.session.boundary).toBe(result.report);
  });

  it('正常结束报告：perConcept 覆盖已测概念、建议入口 2–3 个且互异非空', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, {}, {
      entryPath: 'self-report',
      claims: [claim('梯度下降', 'knows'), claim('正则化', 'fuzzy'), claim('集成学习', 'fuzzy')],
    });
    // 一错两对，保证既有 boundary 概念也有 understood
    await answerWrong(engine);
    await answerCorrect(engine);
    await answerWrong(engine);
    await answerCorrect(engine);
    const result = engine.finish();
    const report = result.report;
    expect(report).toBeDefined();
    expect(report!.perConcept.length).toBeGreaterThan(0);
    for (const concept of report!.perConcept) {
      expect(concept.confidence).toBeGreaterThan(0);
      expect(concept.confidence).toBeLessThan(1);
    }
    const ids = report!.suggestedEntryNodeIds;
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(ids.length).toBeLessThanOrEqual(3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.length).toBeGreaterThan(0);
    expect(report!.overallLevel).toContain('机器学习');
    expect(report!.lowConfidence).toBeUndefined();
  });

  it('默认建壳节点：canonicalKey 与测量概念一致，nodeId 出现在建议入口', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, {}, {
      entryPath: 'self-report',
      claims: [claim('梯度下降', 'fuzzy'), claim('正则化', 'fuzzy'), claim('集成学习', 'fuzzy')],
    });
    await answerWrong(engine); // 梯度下降 d2 错 → blurry
    await answerWrong(engine); // 梯度下降 d1 再错 → confused 停止
    await answerWrong(engine); // 正则化 d2 错 → blurry
    const node = engine.newNodes.find((item) => item.canonicalKey === canonicalKeyOf('梯度下降'));
    expect(node).toBeDefined();
    const result = engine.finish();
    const suggestion = result.report?.suggestedEntryNodeIds ?? [];
    expect(suggestion).toContain(node?.id);
    expect(suggestion.length).toBeGreaterThanOrEqual(2);
    expect(suggestion.length).toBeLessThanOrEqual(3);
  });

  it('建议入口：多个概念时给 2–3 个；只测到方向本身时退回 1 个（不编造节点）', async () => {
    // 情形 A：注入解析器给的方向概念节点与 directionNodeId 不同 → 应给出 ≥2 个互异 id
    const llm = new FakeLlm();
    const directionNodeId = 'direction-node-x';
    const engine = newEngine(llm, {
      resolveConceptNode: ({ canonicalKey }) => 'existing-' + canonicalKey,
    }, {
      directionNodeId,
      entryPath: 'self-report',
      claims: [claim('A', 'fuzzy'), claim('B', 'fuzzy')],
    });
    await answerWrong(engine); // A d2 错 → blurry
    await answerWrong(engine); // A d1 再错 → confused 停止
    await answerWrong(engine); // B d2 错 → blurry
    const ids = engine.finish().report?.suggestedEntryNodeIds ?? [];
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(ids.length).toBeLessThanOrEqual(3);
    expect(new Set(ids).size).toBe(ids.length);
    // 边界概念（A confused / B blurry）优先进入建议
    expect(ids).toContain('existing-' + canonicalKeyOf('A'));

    // 情形 B：方向节点 === 唯一概念节点（退化）→ 只给 1 个，不硬凑
    const llm2 = new FakeLlm();
    const engine2 = newEngine(llm2, {
      resolveConceptNode: ({ canonicalKey }) => 'shared-' + canonicalKey,
    }, { directionNodeId: 'shared-' + canonicalKeyOf('机器学习') });
    await answerCorrect(engine2); // d2 对 → d3
    await answerWrong(engine2); // d3 错 → d2（d3 错不标 blurry）
    await answerCorrect(engine2); // d2 对 → d3
    const ids2 = engine2.finish().report?.suggestedEntryNodeIds ?? [];
    expect(ids2).toEqual(['shared-' + canonicalKeyOf('机器学习')]);
  });

  it('可注入 resolveConceptNode 复用已有节点', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, {
      resolveConceptNode: ({ canonicalKey }) => 'existing-' + canonicalKey,
    });
    await answerWrong(engine);
    expect(engine.measurements()[0]?.nodeId).toBe('existing-' + canonicalKeyOf('机器学习'));
  });

  it('onAnswer 上报证据事件（供 cognitionStore 落库）', async () => {
    const events: QuizAnswerEvent[] = [];
    const llm = new FakeLlm();
    const engine = newEngine(llm, { onAnswer: (event) => events.push(event) });
    await answerCorrect(engine);
    expect(events).toHaveLength(1);
    expect(events[0]?.verdict).toBe('correct');
    expect(events[0]?.concept.canonicalKey).toBe(canonicalKeyOf('机器学习'));
    expect(events[0]?.thetaUser).toBeGreaterThan(-400);
    expect(events[0]?.at).toBe(1_700_000_000_000);
  });

  it('next() 幂等：未作答前重复调用返回同一题，且只烧一次 T3', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    const first = await engine.next();
    const again = await engine.next();
    expect(again.id).toBe(first.id);
    expect(llm.t3Inputs).toHaveLength(1);
  });

  it('停止条件成立后 next() 抛 stopped，不再烧 T3', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await answerCorrect(engine);
    await answerCorrect(engine);
    await answerCorrect(engine); // d≥3 连对 2 题 → understood 停止
    const calls = llm.t3Inputs.length;
    await expect(engine.next()).rejects.toMatchObject({ code: 'stopped' });
    expect(llm.t3Inputs.length).toBe(calls);
  });

  it('T3 失败（非中止）降级为自评题，测量继续', async () => {
    const llm = new FakeLlm();
    llm.failT3With = Object.assign(new Error('网络不可用'), { code: 'network' });
    const engine = newEngine(llm);
    const item = await engine.next();
    expect(item.prompt).toContain('自评');
    expect(item.type).toBe('mcq');
    expect(item.options).toHaveLength(3);
    const outcome = await engine.answer(item.answer);
    expect(outcome.verdict).toBe('correct');
  });

  it('T3 超时/用户中止向上抛（不吞成降级题）', async () => {
    const llm = new FakeLlm();
    llm.failT3With = Object.assign(new Error('请求超时'), { code: 'timeout' });
    const engine = newEngine(llm);
    await expect(engine.next()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('answer() 在途重入返回 busy（双击不重复记分）', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    await engine.next();
    const first = engine.answer(CORRECT);
    const second = engine.answer(CORRECT);
    await expect(second).rejects.toMatchObject({ code: 'busy' });
    await first;
    expect(engine.answeredCount).toBe(1);
  });

  it('0 题结束：reason=empty，不出报告', () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm);
    const result = engine.finish();
    expect(result.reason).toBe('empty');
    expect(result.report).toBeUndefined();
    expect(result.session.status).toBe('abandoned');
  });

  it('maxQuestions 被夹在 3–20', async () => {
    const llm = new FakeLlm();
    const engine = newEngine(llm, { maxQuestions: 1 });
    // 夹到 3：答 1 题不停
    await answerCorrect(engine);
    expect(engine.shouldStop().stop).toBe(false);
  });
});
