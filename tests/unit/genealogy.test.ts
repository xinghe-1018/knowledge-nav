import { beforeEach, describe, expect, it } from 'vitest';
import { conceptConfidence, initialConceptTheta } from '@/services/elo';
import {
  activeUserMark,
  STUDIED_DWELL_MS,
  formatEvidenceTime,
  summarizeEvidence,
  initializeFromSelfReport,
  recordCorrection,
  recordNodeOpen,
  recordNodeStudied,
  recordQuizEvidence,
  setUserMark,
} from '@/services/genealogy';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { createConceptNode } from '@/types/factories';

function addNode(label: string, id?: string): string {
  const node = createConceptNode({ label, kind: 'keyword', granularity: 2 });
  if (id !== undefined) node.id = id;
  useCognitionStore.getState().upsertNode(node);
  return node.id;
}

function stateOf(nodeId: string) {
  return useCognitionStore.getState().states[nodeId];
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useSettingsStore.getState().reset();
});

describe('recordNodeOpen', () => {
  it('exposure none→seen、visitCount+1、追加无 delta 的 behavior 证据', () => {
    const nodeId = addNode('梯度下降');
    recordNodeOpen(nodeId);

    const state = stateOf(nodeId);
    expect(state?.exposure).toBe('seen');
    expect(state?.visitCount).toBe(1);
    expect(state?.mastery).toBe('unknown');
    expect(state?.lastVisitedAt).toBeGreaterThan(0);
    expect(state?.evidence).toHaveLength(1);
    expect(state?.evidence[0]?.source).toBe('behavior');
    expect(state?.evidence[0]?.delta).toBeUndefined();
  });

  it('再次打开不降级 exposure，但访问计数累加', () => {
    const nodeId = addNode('梯度下降');
    recordNodeOpen(nodeId);
    recordNodeStudied(nodeId, { dwellMs: STUDIED_DWELL_MS + 1, reachedBottom: false });
    recordNodeOpen(nodeId);

    const state = stateOf(nodeId);
    expect(state?.exposure).toBe('studied');
    expect(state?.visitCount).toBe(2);
  });

  it('节点不存在时是空操作', () => {
    recordNodeOpen('missing-node');
    expect(useCognitionStore.getState().states['missing-node']).toBeUndefined();
  });
});

describe('recordNodeStudied', () => {
  it('停留 >20s → studied 并记 behavior 证据', () => {
    const nodeId = addNode('反向传播');
    recordNodeStudied(nodeId, { dwellMs: STUDIED_DWELL_MS + 1, reachedBottom: false });

    const state = stateOf(nodeId);
    expect(state?.exposure).toBe('studied');
    expect(state?.evidence[0]?.source).toBe('behavior');
    expect(state?.evidence[0]?.delta).toBeUndefined();
  });

  it('滚动到底 → studied（即使停留很短）', () => {
    const nodeId = addNode('反向传播');
    recordNodeStudied(nodeId, { dwellMs: 100, reachedBottom: true });
    expect(stateOf(nodeId)?.exposure).toBe('studied');
  });

  it('停留不足且未到底 → 不写任何证据', () => {
    const nodeId = addNode('反向传播');
    recordNodeStudied(nodeId, { dwellMs: 100, reachedBottom: false });
    expect(stateOf(nodeId)).toBeUndefined();
  });
});

describe('recordQuizEvidence', () => {
  it('写 quiz 证据的 mastery/confidence/theta', () => {
    const nodeId = addNode('梯度下降');
    recordQuizEvidence(nodeId, { mastery: 'understood', confidence: 0.7, theta: 150, detail: '答对 2/3' });

    const state = stateOf(nodeId);
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBe(0.7);
    expect(state?.theta).toBe(150);
    expect(state?.evidence[0]?.source).toBe('quiz');
    expect(state?.evidence[0]?.delta).toEqual({ mastery: 'understood', confidence: 0.7, theta: 150 });
  });

  it('mastery=unknown 时不写 mastery（只写 confidence/theta）', () => {
    const nodeId = addNode('梯度下降');
    recordQuizEvidence(nodeId, { mastery: 'unknown', confidence: 0.3, theta: 40, detail: '未测出' });

    const state = stateOf(nodeId);
    expect(state?.mastery).toBe('unknown');
    expect(state?.confidence).toBe(0.3);
    expect(state?.theta).toBe(40);
    expect(state?.evidence[0]?.delta).toEqual({ confidence: 0.3, theta: 40 });
  });

  it('user-mark 之后 quiz unknown 不降级（证据优先级）', () => {
    const nodeId = addNode('梯度下降');
    setUserMark(nodeId, 'understood', '我觉得懂了');
    expect(stateOf(nodeId)?.confidence).toBe(0.95);

    recordQuizEvidence(nodeId, { mastery: 'unknown', confidence: 0.2, theta: -100, detail: '答错' });

    const state = stateOf(nodeId);
    // mastery/confidence 不被低优先级证据覆盖，但 θ_c 与证据仍追加（θ 不受门控）。
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBe(0.95);
    expect(state?.theta).toBe(-100);
    expect(state?.evidence).toHaveLength(2);
  });
});

describe('setUserMark', () => {
  it('understood/blurry/confused 分别写 0.95 / 0.5 / 0.2', () => {
    const nodeId = addNode('梯度下降');
    setUserMark(nodeId, 'blurry');
    expect(stateOf(nodeId)?.mastery).toBe('blurry');
    expect(stateOf(nodeId)?.confidence).toBe(0.5);

    setUserMark(nodeId, 'confused');
    expect(stateOf(nodeId)?.mastery).toBe('confused');
    expect(stateOf(nodeId)?.confidence).toBe(0.2);

    setUserMark(nodeId, 'understood', '真懂了');
    expect(stateOf(nodeId)?.mastery).toBe('understood');
    expect(stateOf(nodeId)?.confidence).toBe(0.95);
    expect(stateOf(nodeId)?.evidence.at(-1)?.detail).toBe('真懂了');
  });

  it('同一个判断连点两次：第二次不写记录、不改状态', () => {
    const nodeId = addNode('梯度下降');
    const first = setUserMark(nodeId, 'understood');
    const before = stateOf(nodeId);
    const second = setUserMark(nodeId, 'understood');

    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);
    expect(second.undo()).toBe(false);
    expect(stateOf(nodeId)).toBe(before);
    expect(before?.evidence.filter((item) => item.source === 'user-mark')).toHaveLength(1);
  });

  it('改选只保留当前 self-mark，旧 quiz 线索仍保留；撤销回到改选前', () => {
    const nodeId = addNode('梯度下降');
    recordQuizEvidence(nodeId, { mastery: 'confused', confidence: 0.2, theta: -100, detail: '测验答错' });
    setUserMark(nodeId, 'blurry');
    const switched = setUserMark(nodeId, 'understood', '再想一遍');
    const afterSwitch = stateOf(nodeId);

    expect(switched.changed).toBe(true);
    expect(activeUserMark(afterSwitch)).toBe('understood');
    expect(afterSwitch?.mastery).toBe('understood');
    expect(afterSwitch?.confidence).toBe(0.95);
    expect(afterSwitch?.evidence.filter((item) => item.source === 'user-mark')).toHaveLength(1);
    expect(afterSwitch?.evidence.filter((item) => item.source === 'quiz')).toHaveLength(1);
    expect(afterSwitch?.evidence.find((item) => item.source === 'quiz')?.delta?.mastery).toBe('confused');

    expect(switched.undo()).toBe(true);
    expect(activeUserMark(stateOf(nodeId))).toBe('blurry');
    expect(stateOf(nodeId)?.mastery).toBe('blurry');
    expect(stateOf(nodeId)?.evidence.filter((item) => item.source === 'quiz')).toHaveLength(1);
  });

  it('撤销前又写入新证据：不覆盖新状态，撤销明确失败', () => {
    const nodeId = addNode('梯度下降');
    const marked = setUserMark(nodeId, 'understood');
    recordQuizEvidence(nodeId, { mastery: 'unknown', confidence: 0.2, theta: -100, detail: '答错' });
    const latest = stateOf(nodeId);

    expect(marked.undo()).toBe(false);
    expect(stateOf(nodeId)).toBe(latest);
    expect(stateOf(nodeId)?.theta).toBe(-100);
    expect(activeUserMark(stateOf(nodeId))).toBe('understood');
  });
});

describe('recordCorrection', () => {
  it('追加 correction 证据并置 userFlag.corrected，但不改掌握度', () => {
    const nodeId = addNode('梯度下降');
    setUserMark(nodeId, 'understood');
    recordCorrection(nodeId, '正文把学习率写错了');

    const node = useCognitionStore.getState().nodes[nodeId];
    expect(node?.userFlag?.corrected).toBe(true);
    const state = stateOf(nodeId);
    expect(state?.evidence.at(-1)?.source).toBe('correction');
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBe(0.95);
  });
});

describe('initializeFromSelfReport', () => {
  it('knows → understood + θ200（自述只初始化，不覆盖已有更强证据）', () => {
    const nodeId = addNode('梯度下降');
    initializeFromSelfReport(nodeId, 'knows');

    const state = stateOf(nodeId);
    expect(state?.evidence[0]?.source).toBe('self-report');
    expect(state?.theta).toBe(initialConceptTheta('knows'));
    expect(state?.theta).toBe(200);
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBeCloseTo(conceptConfidence(200), 5);
  });

  it('missing → 只写低置信度（unknown 档）', () => {
    const nodeId = addNode('核方法');
    initializeFromSelfReport(nodeId, 'missing');
    const state = stateOf(nodeId);
    expect(state?.mastery).toBe('unknown');
    expect(state?.theta).toBe(-400);
    expect(state?.confidence).toBeCloseTo(conceptConfidence(-400), 5);
  });

  it('自述晚于 user-mark 时不降级', () => {
    const nodeId = addNode('梯度下降');
    setUserMark(nodeId, 'understood');
    initializeFromSelfReport(nodeId, 'confused');
    expect(stateOf(nodeId)?.mastery).toBe('understood');
    expect(stateOf(nodeId)?.confidence).toBe(0.95);
  });
});

describe('给用户看的证据文案（m08500：不出现英文枚举 / θ / 毫秒）', () => {
  it('打开、读到底、停留都用中文描述', () => {
    const nodeId = addNode('注意力机制');
    recordNodeOpen(nodeId);
    expect(stateOf(nodeId)?.evidence.at(-1)?.detail).toBe('打开了这个知识点');

    recordNodeStudied(nodeId, { dwellMs: 21_300, reachedBottom: false });
    const dwell = stateOf(nodeId)?.evidence.at(-1)?.detail ?? '';
    expect(dwell).toContain('在页面停留了');
    expect(dwell).toContain('秒');
    expect(dwell).not.toContain('ms');

    const bottomId = addNode('位置编码');
    recordNodeStudied(bottomId, { dwellMs: 1200, reachedBottom: true });
    expect(stateOf(bottomId)?.evidence.at(-1)?.detail).toBe('读到了页面底部');
  });

  it('标记 / 自述 / 纠错写中文档位与原文，不暴露内部枚举', () => {
    const markId = addNode('残差连接');
    setUserMark(markId, 'blurry');
    expect(stateOf(markId)?.evidence.at(-1)?.detail).toBe('我标记为「模糊」');

    const selfId = addNode('归一化');
    initializeFromSelfReport(selfId, 'knows');
    const self = stateOf(selfId)?.evidence.at(-1)?.detail ?? '';
    expect(self).toBe('自述：比较熟悉');
    expect(self).not.toContain('knows');

    const fixId = addNode('优化器');
    recordCorrection(fixId, '正文把学习率写错了');
    expect(stateOf(fixId)?.evidence.at(-1)?.detail).toBe('我纠错：正文把学习率写错了');
  });
});

describe('学习记录摘要（m08649：逐条流水读不出信息量）', () => {
  const HOUR = 3_600_000;

  it('按来源计数，答对只认「小测：答对」，部分答对/答错不算', () => {
    const summary = summarizeEvidence(
      [
        { source: 'quiz', at: 1, detail: '小测：答对 · 难度 3' },
        { source: 'quiz', at: 2, detail: '小测：部分答对 · 难度 3' },
        { source: 'quiz', at: 3, detail: '小测：答错 · 难度 4' },
        { source: 'behavior', at: 4, detail: '打开了这个知识点' },
        { source: 'user-mark', at: 5, detail: '我标记为「理解」', delta: { mastery: 'understood' } },
      ],
      'understood',
    );
    expect(summary.total).toBe(5);
    expect(summary.bySource.quiz).toBe(3);
    expect(summary.bySource.behavior).toBe(1);
    expect(summary.bySource['user-mark']).toBe(1);
    expect(summary.quizTotal).toBe(3);
    expect(summary.quizCorrect).toBe(1);
  });

  it('掌握度演变按时间升序、去掉连续重复，并以当前掌握度收尾', () => {
    const summary = summarizeEvidence(
      [
        { source: 'self-report', at: 3, detail: '自述：听过但说不清', delta: { mastery: 'blurry' } },
        { source: 'self-report', at: 1, detail: '自述：基本没听过', delta: { mastery: 'unknown' } },
        { source: 'self-report', at: 2, detail: '自述：基本没听过', delta: { mastery: 'unknown' } },
      ],
      'understood',
    );
    expect(summary.trajectory).toEqual(['unknown', 'blurry', 'understood']);
  });

  it('同一笔记录不会让掌握度重复，未变化的当前档不追加', () => {
    const summary = summarizeEvidence(
      [{ source: 'user-mark', at: 1, detail: '我标记为「理解」', delta: { mastery: 'understood' } }],
      'understood',
    );
    expect(summary.trajectory).toEqual(['understood']);
    expect(summarizeEvidence([], 'unknown').trajectory).toEqual(['unknown']);
  });

  it('「共学了 N 天」按本地日期去重，最近时间取最大', () => {
    const base = new Date(2026, 11, 9, 10, 0, 0).getTime();
    const summary = summarizeEvidence(
      [
        { source: 'behavior', at: base, detail: '打开了这个知识点' },
        { source: 'behavior', at: base + 2 * HOUR, detail: '打开了这个知识点' },
        { source: 'behavior', at: base - 24 * HOUR, detail: '打开了这个知识点' },
      ],
      'unknown',
    );
    expect(summary.studiedDays).toBe(2);
    expect(summary.lastAt).toBe(base + 2 * HOUR);
  });

  it('记录时间写成人话：今天 / 昨天 / 月日 / 年月日', () => {
    const now = new Date(2026, 11, 9, 18, 30, 0).getTime();
    expect(formatEvidenceTime(new Date(2026, 11, 9, 9, 5, 0).getTime(), now)).toBe('今天 09:05');
    expect(formatEvidenceTime(new Date(2026, 11, 8, 21, 40, 0).getTime(), now)).toBe('昨天 21:40');
    expect(formatEvidenceTime(new Date(2026, 11, 7, 8, 0, 0).getTime(), now)).toBe('12月7日 08:00');
    expect(formatEvidenceTime(new Date(2025, 0, 2, 7, 3, 0).getTime(), now)).toBe('2025年1月2日 07:03');
  });
});
