import { create } from 'zustand';
import type {
  CandidateBatch,
  ConceptNode,
  Edge,
  Evidence,
  EvidenceSource,
  QuizSession,
  SelfReport,
  UserNodeState,
} from '@/types';
import { createUserNodeState } from '@/types/factories';

/**
 * 证据优先级（OUTLINE §6.4）：user-mark > quiz > behavior > self-report。
 * correction 是「用户纠错」，比 user-mark 更强（用户明确指出内容错误）。
 */
export const EVIDENCE_PRIORITY: Record<EvidenceSource, number> = {
  correction: 5,
  'user-mark': 4,
  quiz: 3,
  behavior: 2,
  'self-report': 1,
};

/** 该状态里「带推断 delta 的最强证据」的优先级；没有则 -1。 */
export function stateEvidencePriority(state: UserNodeState): number {
  let strongest = -1;
  for (const evidence of state.evidence) {
    if (evidence.delta === undefined) continue;
    const priority = EVIDENCE_PRIORITY[evidence.source];
    if (priority > strongest) strongest = priority;
  }
  return strongest;
}

function mergeEvidence(a: Evidence[], b: Evidence[]): Evidence[] {
  const seen = new Set<string>();
  const merged: Evidence[] = [];
  for (const evidence of [...a, ...b].sort((left, right) => left.at - right.at)) {
    const key = evidence.source + '|' + evidence.at + '|' + evidence.detail;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(evidence);
  }
  return merged;
}

const EXPOSURE_RANK = { none: 0, seen: 1, studied: 2 } as const;

function maxExposure(a: UserNodeState['exposure'], b: UserNodeState['exposure']): UserNodeState['exposure'] {
  return EXPOSURE_RANK[a] >= EXPOSURE_RANK[b] ? a : b;
}

/** 合并两个状态（手动合并重复节点用）：证据并集、取更强/更新的推断。 */
export function mergeUserNodeStates(target: UserNodeState, incoming: UserNodeState): UserNodeState {
  const targetPriority = stateEvidencePriority(target);
  const incomingPriority = stateEvidencePriority(incoming);
  const incomingWins =
    incomingPriority > targetPriority ||
    (incomingPriority === targetPriority && incoming.lastVisitedAt > target.lastVisitedAt);
  const stronger = incomingWins ? incoming : target;
  return {
    nodeId: target.nodeId,
    exposure: maxExposure(target.exposure, incoming.exposure),
    mastery: stronger.mastery,
    confidence: stronger.confidence,
    ...(stronger.theta === undefined ? {} : { theta: stronger.theta }),
    evidence: mergeEvidence(target.evidence, incoming.evidence),
    visitCount: target.visitCount + incoming.visitCount,
    lastVisitedAt: Math.max(target.lastVisitedAt, incoming.lastVisitedAt),
    termOpenedKeys: [...new Set([...target.termOpenedKeys, ...incoming.termOpenedKeys])],
  };
}

export interface CognitionState {
  nodes: Record<string, ConceptNode>;
  edges: Edge[];
  states: Record<string, UserNodeState>;
  batches: Record<string, CandidateBatch>;
  quizSessions: Record<string, QuizSession>;
  selfReports: SelfReport[];

  upsertNode: (node: ConceptNode) => void;
  addEdge: (edge: Edge) => void;
  /** 取状态，不存在则初始化一条 unknown/none。 */
  ensureState: (nodeId: string) => UserNodeState;
  /** 追加证据（证据优先级与掌握度推断在 M3 genealogyEngine 实现）。 */
  appendEvidence: (nodeId: string, evidence: Evidence) => void;
  /** 曝光/访问类字段的直接更新（behavior 证据不产生 mastery delta）。 */
  patchState: (
    nodeId: string,
    patch: Partial<Pick<UserNodeState, 'exposure' | 'visitCount' | 'lastVisitedAt' | 'termOpenedKeys'>>,
  ) => void;
  recordTermOpen: (nodeId: string, termKey: string) => void;
  addBatch: (batch: CandidateBatch) => void;
  addQuizSession: (session: QuizSession) => void;
  addSelfReport: (report: SelfReport) => void;
  resetCognition: () => void;
  /** 从持久化工作副本恢复（M4，OUTLINE §10）。 */
  hydrate: (snapshot: Partial<CognitionSnapshot>) => void;
  /**
   * 手动「合并为同一概念」（OUTLINE §6.6 用户主权）：把 duplicateId 并入 targetId，
   * 迁移边/父引用/批次/会话引用与状态证据，然后删除重复节点。视图栈由调用方处理。
   */
  mergeNodesInto: (targetId: string, duplicateId: string) => MergeNodesResult;
}

export interface CognitionSnapshot {
  nodes: Record<string, ConceptNode>;
  edges: Edge[];
  states: Record<string, UserNodeState>;
  batches: Record<string, CandidateBatch>;
  quizSessions: Record<string, QuizSession>;
  selfReports: SelfReport[];
}

export interface MergeNodesResult {
  targetId: string;
  removedNodeId: string;
  movedEdges: number;
  mergedEvidence: number;
  remappedBatches: number;
  remappedQuizSessions: number;
}

function edgeKey(edge: Edge): string {
  return `${edge.from}|${edge.to}|${edge.type}`;
}

/**
 * 认知状态（OUTLINE §6.4）。M0 骨架：只做存储与证据追加；
 * 证据优先级（user-mark > quiz > behavior > self-report）与掌握度推断在 M3 落地。
 */
export const useCognitionStore = create<CognitionState>()((set, get) => ({
  nodes: {},
  edges: [],
  states: {},
  batches: {},
  quizSessions: {},
  selfReports: [],

  upsertNode: (node) => {
    set((state) => ({ nodes: { ...state.nodes, [node.id]: node } }));
  },

  addEdge: (edge) => {
    set((state) => {
      const exists = state.edges.some((item) => edgeKey(item) === edgeKey(edge));
      return exists ? state : { edges: [...state.edges, edge] };
    });
  },

  ensureState: (nodeId) => {
    const existing = get().states[nodeId];
    if (existing) return existing;
    const created = createUserNodeState(nodeId);
    set((state) => ({ states: { ...state.states, [nodeId]: created } }));
    return created;
  },

  appendEvidence: (nodeId, evidence) => {
    set((state) => {
      const current = state.states[nodeId] ?? createUserNodeState(nodeId);
      // §6.4 证据优先级：低优先级证据只追加、不覆盖更强的推断
      // （否则一次 quiz 的 unknown 会把 user-mark 的 understood/0.95 降级）。
      const canOverride = EVIDENCE_PRIORITY[evidence.source] >= stateEvidencePriority(current);
      const delta = evidence.delta;
      const next: UserNodeState = {
        ...current,
        evidence: [...current.evidence, evidence],
        lastVisitedAt: evidence.at,
        ...(canOverride && delta?.mastery !== undefined ? { mastery: delta.mastery } : {}),
        ...(canOverride && delta?.confidence !== undefined ? { confidence: delta.confidence } : {}),
        // θ_c 是数值校准量，不受优先级门控：它只供下一题参考，不直接改展示档位。
        ...(delta?.theta === undefined ? {} : { theta: delta.theta }),
      };
      return { states: { ...state.states, [nodeId]: next } };
    });
  },

  patchState: (nodeId, patch) => {
    set((state) => {
      const current = state.states[nodeId] ?? createUserNodeState(nodeId);
      return { states: { ...state.states, [nodeId]: { ...current, ...patch } } };
    });
  },

  recordTermOpen: (nodeId, termKey) => {
    set((state) => {
      const current = state.states[nodeId] ?? createUserNodeState(nodeId);
      if (current.termOpenedKeys.includes(termKey)) return state;
      const next: UserNodeState = {
        ...current,
        termOpenedKeys: [...current.termOpenedKeys, termKey],
        exposure: current.exposure === 'none' ? 'seen' : current.exposure,
      };
      return { states: { ...state.states, [nodeId]: next } };
    });
  },

  addBatch: (batch) => {
    set((state) => ({ batches: { ...state.batches, [batch.id]: batch } }));
  },

  addQuizSession: (session) => {
    set((state) => ({ quizSessions: { ...state.quizSessions, [session.id]: session } }));
  },

  addSelfReport: (report) => {
    set((state) => ({ selfReports: [...state.selfReports, report] }));
  },

  resetCognition: () =>
    set({ nodes: {}, edges: [], states: {}, batches: {}, quizSessions: {}, selfReports: [] }),

  hydrate: (snapshot) =>
    set((state) => ({
      nodes: snapshot.nodes ?? state.nodes,
      edges: snapshot.edges ?? state.edges,
      states: snapshot.states ?? state.states,
      batches: snapshot.batches ?? state.batches,
      quizSessions: snapshot.quizSessions ?? state.quizSessions,
      selfReports: snapshot.selfReports ?? state.selfReports,
    })),

  mergeNodesInto: (targetId, duplicateId) => {
    if (targetId === duplicateId) {
      throw new Error('合并节点不能是同一个节点');
    }
    const before = get();
    const target = before.nodes[targetId];
    const duplicate = before.nodes[duplicateId];
    if (target === undefined || duplicate === undefined) {
      throw new Error('合并节点不存在：' + (target === undefined ? targetId : duplicateId));
    }

    const nodes = { ...before.nodes };
    const aliasSet = new Set([...target.aliases, duplicate.label, ...duplicate.aliases]);
    aliasSet.delete(target.label);
    delete nodes[duplicateId];
    nodes[targetId] = {
      ...target,
      aliases: [...aliasSet],
      parentIds: [...new Set([...target.parentIds, ...duplicate.parentIds])].filter((id) => id !== duplicateId),
      // 内容保留 target；target 没有内容才继承 duplicate（不丢已生成内容）
      ...(target.content === undefined && duplicate.content !== undefined ? { content: duplicate.content } : {}),
      summary: target.summary ?? duplicate.summary,
      userFlag: {
        ...duplicate.userFlag,
        ...target.userFlag,
        ...(target.userFlag?.corrected === true || duplicate.userFlag?.corrected === true
          ? { corrected: true }
          : {}),
        ...(target.userFlag?.disputed === true || duplicate.userFlag?.disputed === true
          ? { disputed: true }
          : {}),
      },
    };

    const mappedId = (id: string): string => (id === duplicateId ? targetId : id);
    let movedEdges = 0;
    const edges: Edge[] = [];
    const seenEdges = new Set<string>();
    for (const edge of before.edges) {
      const nextEdge: Edge = { ...edge, from: mappedId(edge.from), to: mappedId(edge.to) };
      if (nextEdge.from === nextEdge.to) continue;
      if (nextEdge.from !== edge.from || nextEdge.to !== edge.to) movedEdges += 1;
      const key = nextEdge.from + '|' + nextEdge.to + '|' + nextEdge.type;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push(nextEdge);
    }

    let mergedEvidence = 0;
    let states = { ...before.states };
    const targetState = before.states[targetId];
    const duplicateState = before.states[duplicateId];
    if (duplicateState !== undefined) {
      const other = { ...duplicateState, nodeId: targetId };
      const merged = targetState === undefined ? other : mergeUserNodeStates(targetState, other);
      mergedEvidence = merged.evidence.length - (targetState?.evidence.length ?? 0);
      states = { ...states, [targetId]: merged };
      delete states[duplicateId];
    }

    let remappedBatches = 0;
    const batches: Record<string, CandidateBatch> = {};
    for (const [id, batch] of Object.entries(before.batches)) {
      // 候选批 items 里引用的 nodeId 也要重映射，否则合并后点旧候选会指向已删除节点（审计 MINOR-9）
      const itemsRemapped = batch.items.some((it) => it.nodeId === duplicateId);
      if (batch.parentNodeId === duplicateId || itemsRemapped) remappedBatches += 1;
      batches[id] = {
        ...batch,
        parentNodeId: mappedId(batch.parentNodeId),
        items: batch.items.map((it) => (it.nodeId === undefined ? it : { ...it, nodeId: mappedId(it.nodeId) })),
      };
    }

    let remappedQuizSessions = 0;
    const quizSessions: Record<string, QuizSession> = {};
    for (const [id, session] of Object.entries(before.quizSessions)) {
      if (session.directionNodeId === duplicateId) remappedQuizSessions += 1;
      quizSessions[id] = { ...session, directionNodeId: mappedId(session.directionNodeId) };
    }

    set({ nodes, edges, states, batches, quizSessions });
    return {
      targetId,
      removedNodeId: duplicateId,
      movedEdges,
      mergedEvidence,
      remappedBatches,
      remappedQuizSessions,
    };
  },
}));

/** 导出快照（M4 exportImport 会复用；M0 仅暴露只读快照）。 */
export function cognitionSnapshot(): Pick<
  CognitionState,
  'nodes' | 'edges' | 'states' | 'batches' | 'quizSessions' | 'selfReports'
> {
  const {
    nodes,
    edges,
    states,
    batches,
    quizSessions,
    selfReports,
  } = useCognitionStore.getState();
  return { nodes, edges, states, batches, quizSessions, selfReports };
}
