import type {
  CandidateBatch,
  CandidateItem,
  CandidateDirection,
  ConceptNode,
  ContentSource,
  ExportedSettings,
  NodeKind,
  Relation,
  Settings,
  UserNodeState,
} from '@/types';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { PROMPT_VERSION } from '@/lib/constants';
import { newId } from '@/lib/id';

/** 新建概念节点（默认空证据、无内容，内容由 T6 懒生成）。 */
export function createConceptNode(input: {
  label: string;
  kind: NodeKind;
  granularity: number;
  summary?: string;
  parentIds?: string[];
  canonicalKey?: string;
  aliases?: string[];
  model?: string;
  difficulty?: ConceptNode['difficulty'];
}): ConceptNode {
  const now = Date.now();
  return {
    id: newId('node'),
    canonicalKey: input.canonicalKey ?? canonicalKeyOf(input.label),
    label: input.label,
    aliases: input.aliases ?? [],
    kind: input.kind,
    granularity: input.granularity,
    ...(input.summary === undefined ? {} : { summary: input.summary }),
    ...(input.difficulty === undefined ? {} : { difficulty: input.difficulty }),
    parentIds: input.parentIds ?? [],
    provenance: {
      model: input.model ?? 'mock',
      promptVersion: PROMPT_VERSION,
      generatedAt: now,
    },
  };
}

/** 候选预节点（OUTLINE §6.2：候选阶段只有 label/canonicalKey/relation/reason）。 */
export function createCandidateItem(input: {
  label: string;
  direction: CandidateDirection;
  relation: Relation;
  reason: string;
  canonicalKey?: string;
  nodeId?: string;
  difficulty?: CandidateItem['difficulty'];
}): CandidateItem {
  return {
    label: input.label,
    canonicalKey: input.canonicalKey ?? canonicalKeyOf(input.label),
    direction: input.direction,
    relation: input.relation,
    reason: input.reason,
    ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
    ...(input.difficulty === undefined ? {} : { difficulty: input.difficulty }),
  };
}

export function createCandidateBatch(input: {
  parentNodeId: string;
  items: CandidateItem[];
  refreshIndex?: number;
}): CandidateBatch {
  return {
    id: newId('batch'),
    parentNodeId: input.parentNodeId,
    items: input.items,
    refreshIndex: input.refreshIndex ?? 0,
    generatedAt: Date.now(),
  };
}

/** 初始谱系状态：全部 unknown / none（OUTLINE §6.4）。 */
export function createUserNodeState(nodeId: string): UserNodeState {
  return {
    nodeId,
    exposure: 'none',
    mastery: 'unknown',
    confidence: 0,
    evidence: [],
    visitCount: 0,
    lastVisitedAt: 0,
    termOpenedKeys: [],
  };
}

/** 构造导出用设置：显式挑字段，杜绝 apiKey 泄漏（AGENTS.md 铁律 5）。 */
export function toExportedSettings(settings: Settings): ExportedSettings {
  return {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    mockMode: settings.mockMode,
    candidateCount: settings.candidateCount,
    quizMaxQuestions: settings.quizMaxQuestions,
    tokenBudget: settings.tokenBudget,
    theme: settings.theme,
    directionMaxDepth: settings.directionMaxDepth,
    confidenceMode: settings.confidenceMode,
    eloK: settings.eloK,
    eloKItem: settings.eloKItem,
    entryDirectEnabled: settings.entryDirectEnabled,
  };
}

export function createContentSource(
  title: string,
  type: ContentSource['type'],
  url?: string,
): ContentSource {
  return { title, type, verified: false, ...(url === undefined ? {} : { url }) };
}
