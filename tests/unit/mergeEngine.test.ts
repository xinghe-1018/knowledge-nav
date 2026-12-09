import { describe, expect, it } from 'vitest';
import { planMerge } from '@/services/persistence/mergeEngine';
import type { CognitionSnapshot } from '@/services/persistence/db';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';
import { createCandidateBatch, createConceptNode, createUserNodeState, toExportedSettings } from '@/types/factories';
import type { Edge, ExportBundle, Settings, UserNodeState, ViewStackEntry } from '@/types';

function makeSettings(): Settings {
  return { ...DEFAULT_SETTINGS, apiKey: 'sk-local', model: 'deepseek-chat' };
}

function emptySnapshot(): CognitionSnapshot {
  return { nodes: {}, edges: [], states: {}, batches: {}, quizSessions: {}, selfReports: [] };
}

function bundleOf(overrides: Partial<ExportBundle>): ExportBundle {
  return {
    schemaVersion: 1,
    appVersion: '0.1.0',
    exportedAt: 1,
    checksum: '0'.repeat(64),
    nodes: [],
    edges: [],
    states: [],
    batches: [],
    quizSessions: [],
    selfReports: [],
    viewStack: [],
    settings: toExportedSettings(makeSettings()),
    ...overrides,
  };
}

const localViewStack: ViewStackEntry[] = [
  { viewId: 'view-local', type: 'node-content', nodeId: 'local-gradient', scrollTop: 88, enteredAt: 10 },
];

describe('planMerge：节点按 canonicalKey 合并', () => {
  it('canonicalKey 命中 → 并为一个节点（保留本地 id/content），新节点照常加入', () => {
    const local = createConceptNode({
      label: '梯度下降',
      kind: 'keyword',
      granularity: 2,
      aliases: ['GD'],
    });
    local.id = 'local-gradient';
    local.content = { markdown: '本地正文', sources: [], confidence: 'high', cachedAt: 1000 };
    const snapshot = emptySnapshot();
    snapshot.nodes[local.id] = local;
    snapshot.edges.push({ from: local.id, to: 'local-child', type: 'related' });

    const remote = createConceptNode({
      label: '梯度下降',
      kind: 'keyword',
      granularity: 2,
      aliases: ['gradient descent'],
    });
    remote.id = 'remote-gradient';
    remote.content = { markdown: '远端正文', sources: [], confidence: 'high', cachedAt: 1000 };

    const newChild = createConceptNode({ label: '动量', kind: 'keyword', granularity: 3 });
    newChild.id = 'remote-momentum';

    const incoming = bundleOf({
      nodes: [remote, newChild],
      edges: [{ from: 'remote-gradient', to: 'remote-momentum', type: 'related' }],
    });

    const result = planMerge({ snapshot, viewStack: localViewStack }, incoming);

    expect(result.summary.mergedNodes).toBe(1);
    expect(result.summary.addedNodes).toBe(1);
    expect(result.merged.snapshot.nodes['local-gradient']).toBeDefined();
    expect(result.merged.snapshot.nodes['remote-gradient']).toBeUndefined();
    const mergedNode = result.merged.snapshot.nodes['local-gradient'];
    expect(mergedNode?.aliases.sort()).toEqual(['GD', 'gradient descent']);
    expect(mergedNode?.content).toEqual(local.content);
    // 导入边被重映射到本地 id，并保留本地已有边
    expect(result.summary.addedEdges).toBe(1);
    const mappedEdge: Edge | undefined = result.merged.snapshot.edges.find(
      (edge) => edge.to === 'remote-momentum',
    );
    expect(mappedEdge?.from).toBe('local-gradient');
    expect(result.merged.snapshot.edges).toHaveLength(2);
    // 视图栈用本地现场
    expect(result.merged.viewStack).toEqual(localViewStack);
    expect(result.merged.viewStack[0]?.scrollTop).toBe(88);
  });

  it('parentIds 去重并随 canonicalKey 重映射', () => {
    const localRoot = createConceptNode({ label: '机器学习', kind: 'direction', granularity: 1 });
    localRoot.id = 'local-ml';
    const snapshot = emptySnapshot();
    snapshot.nodes[localRoot.id] = localRoot;

    const remoteRoot = createConceptNode({ label: '机器学习', kind: 'direction', granularity: 1 });
    remoteRoot.id = 'remote-ml';
    const remoteChild = createConceptNode({
      label: '支持向量机',
      kind: 'keyword',
      granularity: 3,
      parentIds: ['remote-ml', 'remote-ml'],
    });
    remoteChild.id = 'remote-svm';

    const incoming = bundleOf({ nodes: [remoteRoot, remoteChild] });
    const result = planMerge({ snapshot, viewStack: [] }, incoming);

    const svm = result.merged.snapshot.nodes['remote-svm'];
    expect(svm?.parentIds).toEqual(['local-ml']);
  });

  it('导入节点 id 与本地不同概念撞车时换新 id，不覆盖本地节点', () => {
    const localRoot = createConceptNode({ label: '机器学习', kind: 'direction', granularity: 1 });
    localRoot.id = 'shared-id';
    const snapshot = emptySnapshot();
    snapshot.nodes[localRoot.id] = localRoot;

    const colliding = createConceptNode({ label: '过拟合', kind: 'term', granularity: 4 });
    colliding.id = 'shared-id';

    const result = planMerge({ snapshot, viewStack: [] }, bundleOf({ nodes: [colliding] }));

    expect(result.merged.snapshot.nodes['shared-id']?.label).toBe('机器学习');
    const overfit = Object.values(result.merged.snapshot.nodes).find((node) => node.label === '过拟合');
    expect(overfit).toBeDefined();
    expect(overfit?.id).not.toBe('shared-id');
  });
});

describe('planMerge：状态合并与冲突', () => {
  it('证据优先级：user-mark(0.95) 不被较新的 quiz unknown 降级', () => {
    const node = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    node.id = 'n1';
    const localState: UserNodeState = {
      ...createUserNodeState('n1'),
      exposure: 'studied',
      mastery: 'understood',
      confidence: 0.95,
      lastVisitedAt: 1000,
      evidence: [{ source: 'user-mark', at: 1000, detail: '标记理解', delta: { mastery: 'understood', confidence: 0.95 } }],
    };
    const snapshot = emptySnapshot();
    snapshot.nodes.n1 = node;
    snapshot.states.n1 = localState;

    const incomingState: UserNodeState = {
      ...createUserNodeState('n1'),
      exposure: 'seen',
      mastery: 'unknown',
      confidence: 0.25,
      lastVisitedAt: 9000,
      evidence: [{ source: 'quiz', at: 9000, detail: '答错', delta: { confidence: 0.25 } }],
    };

    const result = planMerge(
      { snapshot, viewStack: [] },
      bundleOf({ nodes: [{ ...node }], states: [incomingState] }),
    );

    expect(result.merged.snapshot.states.n1?.mastery).toBe('understood');
    expect(result.merged.snapshot.states.n1?.confidence).toBe(0.95);
    // 证据全量追加（可追溯），不丢 quiz 记录
    expect(result.merged.snapshot.states.n1?.evidence).toHaveLength(2);
    // 不同优先级不算冲突
    expect(result.conflicts).toHaveLength(0);
  });

  it('同级同时刻冲突进 conflicts 并默认取导入值', () => {
    const node = createConceptNode({ label: '反向传播', kind: 'keyword', granularity: 2 });
    node.id = 'n2';
    const localState: UserNodeState = {
      ...createUserNodeState('n2'),
      mastery: 'understood',
      confidence: 0.8,
      lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '本地判定', delta: { mastery: 'understood', confidence: 0.8 } }],
    };
    const snapshot = emptySnapshot();
    snapshot.nodes.n2 = node;
    snapshot.states.n2 = localState;

    const incomingState: UserNodeState = {
      ...createUserNodeState('n2'),
      mastery: 'blurry',
      confidence: 0.4,
      lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '导入判定', delta: { mastery: 'blurry', confidence: 0.4 } }],
    };

    const result = planMerge(
      { snapshot, viewStack: [] },
      bundleOf({ nodes: [{ ...node }], states: [incomingState] }),
    );

    expect(result.conflicts).toHaveLength(2);
    const masteryConflict = result.conflicts.find((conflict) => conflict.field === 'mastery');
    expect(masteryConflict).toMatchObject({
      nodeId: 'n2',
      local: 'understood',
      incoming: 'blurry',
      resolved: 'blurry',
    });
    expect(result.merged.snapshot.states.n2?.mastery).toBe('blurry');
  });

  it('H13：resolutions 逐项裁决冲突（local 覆盖默认 incoming）', () => {
    const node = createConceptNode({ label: '反向传播', kind: 'keyword', granularity: 2 });
    node.id = 'n2';
    const localState: UserNodeState = {
      ...createUserNodeState('n2'),
      mastery: 'understood', confidence: 0.8, lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '本地判定', delta: { mastery: 'understood', confidence: 0.8 } }],
    };
    const snapshot = emptySnapshot();
    snapshot.nodes.n2 = node;
    snapshot.states.n2 = localState;
    const incomingState: UserNodeState = {
      ...createUserNodeState('n2'),
      mastery: 'blurry', confidence: 0.4, lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '导入判定', delta: { mastery: 'blurry', confidence: 0.4 } }],
    };
    const incoming = bundleOf({ nodes: [{ ...node }], states: [incomingState] });

    const mixed = planMerge({ snapshot, viewStack: [] }, incoming, { 'n2|mastery': 'local', 'n2|confidence': 'incoming' });
    expect(mixed.conflicts.find((c) => c.field === 'mastery')?.resolved).toBe('understood');
    expect(mixed.conflicts.find((c) => c.field === 'confidence')?.resolved).toBe(0.4);
    expect(mixed.merged.snapshot.states.n2?.mastery).toBe('understood');
    expect(mixed.merged.snapshot.states.n2?.confidence).toBe(0.4);

    const allLocal = planMerge({ snapshot, viewStack: [] }, incoming, { 'n2|mastery': 'local', 'n2|confidence': 'local' });
    expect(allLocal.merged.snapshot.states.n2?.mastery).toBe('understood');
    expect(allLocal.merged.snapshot.states.n2?.confidence).toBe(0.8);
  });

  it('MINOR-10：confidence 冲突裁决时 θ 跟随所选侧', () => {
    const node = createConceptNode({ label: 'θ冲突', kind: 'keyword', granularity: 2 });
    node.id = 'ntheta';
    const localState: UserNodeState = {
      ...createUserNodeState('ntheta'), mastery: 'understood', confidence: 0.8, theta: 300, lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '本地', delta: { mastery: 'understood', confidence: 0.8, theta: 300 } }],
    };
    const snapshot = emptySnapshot();
    snapshot.nodes.ntheta = node; snapshot.states.ntheta = localState;
    const incomingState: UserNodeState = {
      ...createUserNodeState('ntheta'), mastery: 'blurry', confidence: 0.4, theta: -100, lastVisitedAt: 5000,
      evidence: [{ source: 'quiz', at: 5000, detail: '导入', delta: { mastery: 'blurry', confidence: 0.4, theta: -100 } }],
    };
    const incoming = bundleOf({ nodes: [{ ...node }], states: [incomingState] });
    const pickIncoming = planMerge({ snapshot, viewStack: [] }, incoming, { 'ntheta|confidence': 'incoming' });
    expect(pickIncoming.merged.snapshot.states.ntheta?.theta).toBe(-100);
    const pickLocal = planMerge({ snapshot, viewStack: [] }, incoming, { 'ntheta|confidence': 'local' });
    expect(pickLocal.merged.snapshot.states.ntheta?.theta).toBe(300);
  });

  it('states 的 nodeId 会随 canonicalKey 映射到本地节点', () => {
    const local = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    local.id = 'local-gradient';
    const snapshot = emptySnapshot();
    snapshot.nodes[local.id] = local;

    const remote = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    remote.id = 'remote-gradient';
    const incomingState: UserNodeState = {
      ...createUserNodeState('remote-gradient'),
      mastery: 'blurry',
      confidence: 0.5,
      lastVisitedAt: 100,
      evidence: [{ source: 'quiz', at: 100, detail: 'x', delta: { mastery: 'blurry', confidence: 0.5 } }],
    };

    const result = planMerge({ snapshot, viewStack: [] }, bundleOf({ nodes: [remote], states: [incomingState] }));
    expect(result.merged.snapshot.states['remote-gradient']).toBeUndefined();
    expect(result.merged.snapshot.states['local-gradient']?.nodeId).toBe('local-gradient');
  });
});

describe('planMerge：批次/会话/自述追加', () => {
  it('batches 按 id 去重、引用重映射', () => {
    const local = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    local.id = 'local-gradient';
    const snapshot = emptySnapshot();
    snapshot.nodes[local.id] = local;

    const remote = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    remote.id = 'remote-gradient';
    const batch = createCandidateBatch({
      parentNodeId: 'remote-gradient',
      items: [
        {
          label: '动量',
          canonicalKey: '动量',
          direction: 'vertical',
          relation: 'subtopic',
          reason: '优化器变体',
          nodeId: 'remote-gradient',
        },
      ],
    });
    snapshot.batches[batch.id] = batch;

    const result = planMerge({ snapshot, viewStack: [] }, bundleOf({ nodes: [remote], batches: [batch] }));
    expect(result.summary.addedBatches).toBe(0);
    expect(Object.keys(result.merged.snapshot.batches)).toHaveLength(1);
  });

  it('quizSessions 按 id 去重，directionNodeId / boundary 引用重映射', () => {
    const local = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    local.id = 'local-gradient';
    const snapshot = emptySnapshot();
    snapshot.nodes[local.id] = local;

    const remote = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    remote.id = 'remote-gradient';
    const session = {
      id: 'session-1',
      entryPath: 'direct' as const,
      directionNodeId: 'remote-gradient',
      items: [],
      currentDifficulty: 2 as const,
      status: 'finished' as const,
      boundary: {
        perConcept: [{ canonicalKey: '梯度下降', mastery: 'understood' as const, confidence: 0.7 }],
        suggestedEntryNodeIds: ['remote-gradient'],
        overallLevel: '入门',
        questionsAnswered: 3,
      },
    };

    const result = planMerge({ snapshot, viewStack: [] }, bundleOf({ nodes: [remote], quizSessions: [session] }));
    expect(result.summary.addedSessions).toBe(1);
    expect(result.merged.snapshot.quizSessions['session-1']?.directionNodeId).toBe('local-gradient');
    expect(result.merged.snapshot.quizSessions['session-1']?.boundary?.suggestedEntryNodeIds).toEqual([
      'local-gradient',
    ]);
  });

  it('selfReports 无 id，用内容指纹去重', () => {
    const report = {
      rawText: '我了解梯度下降',
      extracted: [{ canonicalKey: '梯度下降', label: '梯度下降', claim: 'knows' as const, quote: '了解梯度下降' }],
      confirmedByUser: true,
    };
    const snapshot = emptySnapshot();
    snapshot.selfReports = [report];

    const result = planMerge({ snapshot, viewStack: [] }, bundleOf({ selfReports: [{ ...report }] }));
    expect(result.summary.addedReports).toBe(0);

    const different = { ...report, rawText: '我知道学习率' };
    const second = planMerge({ snapshot, viewStack: [] }, bundleOf({ selfReports: [different] }));
    expect(second.summary.addedReports).toBe(1);
    expect(second.merged.snapshot.selfReports).toHaveLength(2);
  });
});
