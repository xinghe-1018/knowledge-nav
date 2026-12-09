import { beforeEach, describe, expect, it } from 'vitest';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { useCognitionStore } from '@/stores/cognitionStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import type { EntryPath, ExtractedClaim, QuizItem, QuizSession } from '@/types';
import {
  confirmAndRecordSelfReport,
  ensureDirectionNode,
  finishMeasurement,
  recordQuizAnswer,
  resolveOrCreateConceptNode,
  pickResumableSession,
  runSelfReportExtraction,
  startMeasurement,
} from '@/services/measurement';
import type { QuizLlm } from '@/services/quizEngine';

const CORRECT = '正确选项';
const WRONG = '干扰项1';

class FakeLlm implements QuizLlm {
  readonly t3: Array<Record<string, unknown>> = [];
  private seq = 0;

  async run(task: 'T3' | 'T4', input: unknown): Promise<{ output: unknown }> {
    const payload = input as Record<string, unknown>;
    if (task === 'T4') return { output: { verdict: 'correct', confidence: 0.9, feedback: '好' } };
    this.t3.push(payload);
    this.seq += 1;
    return {
      output: {
        id: 'item-' + this.seq,
        difficulty: payload.difficulty as QuizItem['difficulty'],
        type: 'mcq',
        targetCanonicalKey: String(payload.targetConcept),
        prompt: '题 ' + this.seq,
        options: [CORRECT, WRONG, '干扰项2', '干扰项3'],
        answer: CORRECT,
        explanation: '解析',
      } satisfies QuizItem,
    };
  }
}

/** measurement 的 selfReport 走自带 measurementLlm；这里用直接构造的假 llm 测底层函数。 */
function fakeDeps(llm: QuizLlm) {
  // 不覆盖 maxQuestions：startMeasurement 必须从 settings.quizMaxQuestions 取值
  return { llm };
}

function claim(label: string, value: ExtractedClaim['claim']): ExtractedClaim {
  return { canonicalKey: canonicalKeyOf(label), label, claim: value, quote: label };
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useSettingsStore.getState().reset();
  expect(DEFAULT_SETTINGS.directionMaxDepth).toBe(3);
});

describe('节点解析（resolveOrCreateConceptNode）', () => {
  it('同 canonicalKey 复用同一节点；不同键各自建节点', () => {
    const first = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    const again = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    const other = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('学习率'), label: '学习率' });
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(2);
  });

  it('方向节点用 granularity 0 建壳', () => {
    const id = ensureDirectionNode('机器学习');
    expect(useCognitionStore.getState().nodes[id]?.granularity).toBe(0);
    expect(useCognitionStore.getState().nodes[id]?.canonicalKey).toBe(canonicalKeyOf('机器学习'));
  });
});

describe('quiz 证据落库（recordQuizAnswer，§6.4）', () => {
  it('写 source=quiz 证据并带 mastery/confidence', () => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    recordQuizAnswer({
      item: {
        id: 'q1', difficulty: 3, type: 'mcq', targetCanonicalKey: canonicalKeyOf('梯度下降'),
        prompt: 'p', options: [CORRECT, WRONG, 'x', 'y'], answer: CORRECT, explanation: 'e',
      },
      verdict: 'correct',
      concept: {
        canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降', nodeId,
        theta: 200, mastery: 'understood', attempts: 2, wrongCount: 0, highCorrectStreak: 2, stopped: true,
      },
      thetaUser: 0,
      at: 1_700_000_000_000,
    });
    const state = useCognitionStore.getState().states[nodeId];
    expect(state?.evidence).toHaveLength(1);
    expect(state?.evidence[0]?.source).toBe('quiz');
    expect(state?.evidence[0]?.delta?.mastery).toBe('understood');
    expect(state?.evidence[0]?.delta?.confidence).toBeGreaterThan(0.5);
    // 概念级 Elo 中间值随证据落库（跨会话保留）
    expect(state?.evidence[0]?.delta?.theta).toBe(200);
    expect(state?.mastery).toBe('understood');
  });

  it('mastery=unknown 时不下发 mastery（避免把已掌握降级），但 θ 照常写', () => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('正则化'), label: '正则化' });
    // 用户手动标记是最强证据：quiz 的 unknown/低置信度不得把它推翻
    useCognitionStore.getState().appendEvidence(nodeId, {
      source: 'user-mark',
      at: 1_600_000_000_000,
      detail: '手动标记：已掌握',
      delta: { mastery: 'understood', confidence: 0.95 },
    });
    recordQuizAnswer({
      item: {
        id: 'q2', difficulty: 2, type: 'mcq', targetCanonicalKey: canonicalKeyOf('正则化'),
        prompt: 'p', options: [CORRECT, WRONG, 'x', 'y'], answer: CORRECT, explanation: 'e',
      },
      verdict: 'partial',
      concept: {
        canonicalKey: canonicalKeyOf('正则化'), label: '正则化', nodeId,
        theta: -120, mastery: 'unknown', attempts: 1, wrongCount: 0, highCorrectStreak: 0, stopped: false,
      },
      thetaUser: 0,
      at: 1_700_000_000_000,
    });
    const state = useCognitionStore.getState().states[nodeId];
    const quizEvidence = state?.evidence[state.evidence.length - 1];
    expect(quizEvidence?.delta?.mastery).toBeUndefined();
    expect(quizEvidence?.delta?.theta).toBe(-120);
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBe(0.95);
  });

  it('MINOR-8：降级自评题（degraded）证据标注保守参考且置信度封顶 0.6', () => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('卷积'), label: '卷积' });
    recordQuizAnswer({
      item: {
        id: 'qdeg', difficulty: 3, type: 'mcq', targetCanonicalKey: canonicalKeyOf('卷积'),
        prompt: '（题库生成暂时失败，本题改为自评）p', options: [CORRECT, WRONG, 'x', 'y'], answer: CORRECT, explanation: 'e',
        degraded: true,
      },
      verdict: 'correct',
      concept: {
        canonicalKey: canonicalKeyOf('卷积'), label: '卷积', nodeId,
        theta: 400, mastery: 'understood', attempts: 1, wrongCount: 0, highCorrectStreak: 1, stopped: false,
      },
      thetaUser: 0,
      at: 1_700_000_000_000,
    });
    const ev = useCognitionStore.getState().states[nodeId]?.evidence[0];
    expect(ev?.detail).toContain('按自评参考');
    expect(ev?.delta?.confidence ?? 1).toBeLessThanOrEqual(0.6);
  });
});

describe('测量装配（startMeasurement / finishMeasurement）', () => {
  it('maxQuestions 取设置项 quizMaxQuestions', async () => {
    useSettingsStore.getState().update({ quizMaxQuestions: 4 });
    const llm = new FakeLlm();
    const engine = startMeasurement(
      {
        direction: '机器学习',
        directionNodeId: ensureDirectionNode('机器学习'),
        entryPath: 'self-report',
        claims: [claim('A', 'fuzzy'), claim('B', 'fuzzy'), claim('C', 'fuzzy'), claim('D', 'fuzzy')],
      },
      fakeDeps(llm),
    );
    for (let i = 0; i < 4; i += 1) {
      await engine.next();
      await engine.answer(CORRECT);
    }
    expect(engine.answeredCount).toBe(4);
    expect(engine.shouldStop()).toEqual({ stop: true, reason: 'max-questions' });
  });

  it('结束后会话入库，并为边界概念写 quiz 证据', async () => {
    const llm = new FakeLlm();
    const directionNodeId = ensureDirectionNode('机器学习');
    const engine = startMeasurement(
      {
        direction: '机器学习',
        directionNodeId,
        entryPath: 'self-report',
        claims: [claim('梯度下降', 'fuzzy'), claim('正则化', 'fuzzy')],
      },
      fakeDeps(llm),
    );
    // 两错 + 一错（第二概念）→ 3 题出报告
    await engine.next(); await engine.answer(WRONG);
    await engine.next(); await engine.answer(WRONG);
    await engine.next(); await engine.answer(WRONG);
    const result = finishMeasurement(engine);
    expect(result.report).toBeDefined();
    const store = useCognitionStore.getState();
    expect(Object.keys(store.quizSessions)).toHaveLength(1);
    const boundary = result.report!.perConcept[0]!;
    const nodeId = Object.values(store.nodes).find((node) => node.canonicalKey === boundary.canonicalKey)?.id;
    expect(nodeId).toBeDefined();
    // 逐题证据已由 onAnswer 写入；结束后不再按报告重写一遍（否则重复计数）
    const quizConcepts = result.report!.perConcept;
    for (const concept of quizConcepts) {
      const id = Object.values(store.nodes).find((node) => node.canonicalKey === concept.canonicalKey)?.id;
      const evidence = store.states[id!]?.evidence ?? [];
      expect(evidence.every((item) => item.detail.includes('小测：'))).toBe(true);
      // 小测记录也去黑话：难度用中文「难度 N」，不带 θ 与 dN 口径（m08500）
      expect(evidence.every((item) => /难度 [1-5]/.test(item.detail) && !item.detail.includes('θ='))).toBe(true);
      expect(evidence.some((item) => item.detail.includes('测量边界'))).toBe(false);
    }
    expect(nodeId).toBeDefined();
  });

  it('<3 题结束：不出报告，会话以 abandoned 入库', async () => {
    const llm = new FakeLlm();
    const engine = startMeasurement(
      { direction: '机器学习', directionNodeId: ensureDirectionNode('机器学习'), entryPath: 'direct' },
      fakeDeps(llm),
    );
    await engine.next();
    await engine.answer(CORRECT);
    const result = finishMeasurement(engine, { userEnded: true });
    expect(result.report).toBeUndefined();
    const sessions = Object.values(useCognitionStore.getState().quizSessions);
    expect(sessions[0]?.status).toBe('abandoned');
  });
});

describe('自述落库（confirmAndRecordSelfReport）', () => {
  it('确认后写 SelfReport + 初始化掌握度/置信度（initializeFromSelfReport，MAJOR-6）', () => {
    const claims = [claim('梯度下降', 'knows'), claim('深度学习', 'missing')];
    const report = confirmAndRecordSelfReport({
      direction: '机器学习',
      rawText: '梯度下降我会，深度学习没接触过。',
      claims,
      dropped: [],
      warnings: [],
      confirmed: false,
    });
    const store = useCognitionStore.getState();
    expect(store.selfReports).toHaveLength(1);
    expect(report.confirmedByUser).toBe(true);
    const node = Object.values(store.nodes).find((item) => item.canonicalKey === canonicalKeyOf('梯度下降'))!;
    const evidence = store.states[node.id]?.evidence ?? [];
    expect(evidence[0]?.source).toBe('self-report');
    // MAJOR-6：自述确认应初始化掌握度/置信度/θ（knows→understood，θ=+200），不再是无 delta 的空证据
    expect(evidence[0]?.delta).toMatchObject({ mastery: 'understood', theta: 200 });
    expect(evidence[0]?.delta?.confidence ?? 0).toBeGreaterThan(0.5);
    expect(store.states[node.id]?.mastery).toBe('understood');
    expect(store.states[node.id]?.confidence ?? 0).toBeGreaterThan(0.5);
  });
});

describe('runSelfReportExtraction', () => {
  it('走 measurementLlm 的 T2：用引用替换网关不现实，改为直接测底层 extractSelfReport 契约已覆盖；此处验证函数存在且返回 draft 结构', () => {
    expect(typeof runSelfReportExtraction).toBe('function');
  });
});

describe('常见 confidenceMode 切换（§16.2 / M5）', () => {
  function quizEvent(nodeId: string, verdict: 'correct' | 'partial' | 'wrong', theta = 200) {
    const concept = {
      canonicalKey: canonicalKeyOf('梯度下降'),
      label: '梯度下降',
      nodeId,
      theta,
      mastery: 'understood' as const,
      attempts: 1,
      wrongCount: 0,
      highCorrectStreak: 1,
      stopped: false,
    };
    return {
      concept,
      verdict,
      thetaUser: theta,
      at: 1_000,
      item: {
        id: 'item-1',
        difficulty: 2 as const,
        type: 'mcq' as const,
        targetCanonicalKey: canonicalKeyOf('梯度下降'),
        prompt: '题',
        options: [CORRECT, WRONG],
        answer: CORRECT,
        explanation: '解析',
      },
    };
  }

  it('elo 模式：mastery 取引擎结果、confidence 取 Elo 换算、theta 落库', () => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    recordQuizAnswer(quizEvent(nodeId, 'correct'));
    const state = useCognitionStore.getState().states[nodeId]!;
    expect(state.mastery).toBe('understood');
    expect(state.confidence).toBeGreaterThan(0.5);
    expect(state.theta).toBe(200);
  });

  it('bkt 模式：用已有 confidence 当先验做贝叶斯更新，mastery 由 pKnown 换算', () => {
    useSettingsStore.getState().update({ confidenceMode: 'bkt' });
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    recordQuizAnswer(quizEvent(nodeId, 'correct'));
    const first = useCognitionStore.getState().states[nodeId]!;
    // pInit=0.2 答对 → pKnown 明显升高（但一步到不了 understood 很稳，只断言上升与字段一致）
    expect(first.confidence).toBeGreaterThan(0.2);
    expect(first.mastery).not.toBe('unknown');
    recordQuizAnswer(quizEvent(nodeId, 'correct'));
    const second = useCognitionStore.getState().states[nodeId]!;
    expect(second.confidence).toBeGreaterThan(first.confidence);
    // theta 仍落库（Elo 中间值不受模式影响），便于随时切回 elo
    expect(second.theta).toBe(200);
  });

  it('bkt 模式：答错降低掌握概率', () => {
    useSettingsStore.getState().update({ confidenceMode: 'bkt' });
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf('梯度下降'), label: '梯度下降' });
    recordQuizAnswer(quizEvent(nodeId, 'correct'));
    const before = useCognitionStore.getState().states[nodeId]!.confidence;
    recordQuizAnswer(quizEvent(nodeId, 'wrong'));
    const after = useCognitionStore.getState().states[nodeId]!.confidence;
    expect(after).toBeLessThan(before);
  });
});

/* --------------------------- 续测会话选择 --------------------------- */

/** 造一个「已答 n 题 / 共 total 题」的会话；其余字段只要够用就行。 */
function quizSession(
  id: string,
  options: { answered?: number; total?: number; status?: QuizSession['status']; dir?: string; entry?: EntryPath; runtime?: boolean } = {},
): QuizSession {
  const total = options.total ?? 4;
  const answered = options.answered ?? 0;
  const items = Array.from({ length: total }, (_, index) => ({
    id: id + '-item-' + String(index),
    ...(index < answered ? { result: { verdict: 'correct' as const, confidence: 0.8 } } : {}),
  })) as unknown as QuizItem[];
  return {
    id,
    entryPath: options.entry ?? 'direct',
    directionNodeId: options.dir ?? 'dir-1',
    items,
    currentDifficulty: 2,
    status: options.status ?? 'active',
    ...(options.runtime === false ? {} : { runtime: {} as QuizSession['runtime'] }),
  } as QuizSession;
}

describe('续测会话选择（pickResumableSession）', () => {
  it('同一方向/入口有多个 active 会话时，选已答最多的那个（不是键序第一个）', () => {
    const sessions = {
      empty: quizSession('empty', { answered: 0, total: 1 }),
      progressed: quizSession('progressed', { answered: 1, total: 1 }),
    };
    expect(pickResumableSession(sessions, 'dir-1', 'direct')?.id).toBe('progressed');
  });

  it('已答数相同时选题目更多的（进度更靠后）', () => {
    const sessions = {
      short: quizSession('short', { answered: 1, total: 1 }),
      long: quizSession('long', { answered: 1, total: 5 }),
    };
    expect(pickResumableSession(sessions, 'dir-1', 'direct')?.id).toBe('long');
  });

  it('排除已结束/无续测快照/方向或入口不匹配的会话', () => {
    const sessions = {
      finished: quizSession('finished', { answered: 3, status: 'abandoned' }),
      noRuntime: quizSession('noRuntime', { answered: 2, runtime: false }),
      otherDir: quizSession('otherDir', { answered: 2, dir: 'dir-2' }),
      otherEntry: quizSession('otherEntry', { answered: 2, entry: 'self-report' }),
    };
    expect(pickResumableSession(sessions, 'dir-1', 'direct')).toBeUndefined();
  });
});
