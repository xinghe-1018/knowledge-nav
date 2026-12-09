/**
 * 术语库索引（2026-12-09 m05020 用户：「先不要术语了，把术语按照学科归类一下放在另一个界面」）。
 *
 * 知识树里不再合成术语节点（那颗下划虚线的小书节点已移除）；术语改到独立页面 /terms，
 * 按学科分组列出来。数据来源与之前一致、仍然不写 cognitionStore、不进导出：
 *   ① 节点正文里的 [[term:key|显示文本]] 标记（T6/T8 输出天然带，mock 也有）；
 *   ② 用户真的点开过的术语（UserNodeState.termOpenedKeys）。
 *
 * 学科归属直接用 subjects.ts 的索引：一个术语被哪些学科下的知识点提到，就出现在那几个分组里；
 * 没有任何学科归属的知识点（例如还没选方向的散点）提到它时，落到「未归类」。
 */
import { useCognitionStore } from '@/stores/cognitionStore';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { splitMarkup } from '@/services/markup';
import { buildSubjectIndex, type SubjectInfo } from '@/services/subjects';
import { aggregateTermDifficulty, difficultyOfNodeShallow } from '@/services/difficulty';
import type { ConceptNode, Edge, QuizDifficulty, UserNodeState } from '@/types';

export interface TermEntry {
  /** 术语键：点 /term/:key 用它（来自标记的 key；只有打开记录时退化用归一化键）。 */
  key: string;
  /** 显示名（标记里的显示文本；只有打开记录时用原文）。 */
  label: string;
  /** 提到它的知识点 id（按 id 排序，第一个拿来当返回来源）。 */
  nodeIds: string[];
  /** 用户点开过没有。 */
  opened: boolean;
  /**
   * 术语难度 1–5（m06170）：取「提到它的知识点里最难的那一个」——
   * 术语本身没有 T 任务产出难度，但它在什么深度被提到，能如实反映它有多难。
   */
  difficulty: QuizDifficulty;
}

export interface TermSubjectGroup {
  /** 学科根 id；undefined = 未归类。 */
  subjectId?: string;
  label: string;
  terms: TermEntry[];
}

export interface TermIndex {
  groups: TermSubjectGroup[];
  /** 去重后的术语总数（同一术语跨学科只算一个）。 */
  total: number;
}

export type EdgeCollection = Readonly<Record<string, Edge>> | readonly Edge[];

function edgeListOf(edges: EdgeCollection | undefined): Edge[] {
  if (edges === undefined) return [];
  return Array.isArray(edges) ? [...edges] : Object.values(edges);
}

/** 术语排序：难度由易到难，同难度按名称中文序。 */
function compareTermByDifficulty(a: TermEntry, b: TermEntry): number {
  const diff = a.difficulty - b.difficulty;
  if (diff !== 0) return diff;
  return a.label.localeCompare(b.label, 'zh-Hans-CN');
}

export interface BuildTermIndexOptions {
  nodes?: Record<string, ConceptNode>;
  edges?: EdgeCollection;
  states?: Record<string, UserNodeState>;
  /** 学科索引（可注入，测试用）；缺省由 nodes + edges 现算。 */
  subjects?: SubjectInfo[];
}

/**
 * 建术语库索引。纯函数（默认参数才读 store 快照），便于单测。
 */
export function buildTermIndex(options: BuildTermIndexOptions = {}): TermIndex {
  const snapshot = useCognitionStore.getState();
  const nodes = options.nodes ?? snapshot.nodes;
  const edges = options.edges ?? snapshot.edges;
  const states = options.states ?? snapshot.states;
  const subjectIndex = buildSubjectIndex(nodes, edgeListOf(edges));
  const subjectById = new Map(subjectIndex.subjects.map((subject) => [subject.id, subject]));

  type TermRef = { key: string; label: string; nodes: Set<string>; opened: boolean };
  // 同一术语可能以不同显示名出现（标记里写「马尔可夫决策过程」、正文另一处写「MDP」）：
  // 键相同或归一化标签相同都算同一条，避免列表里重复两条。
  const refsByKey = new Map<string, TermRef>();
  const refsByLabel = new Map<string, TermRef>();
  const allRefs = new Set<TermRef>();
  const addRef = (nodeId: string, rawKey: string, rawLabel: string, opened: boolean): void => {
    const label = rawLabel.trim();
    if (label === "") return;
    const key = rawKey.trim();
    const labelKey = canonicalKeyOf(label);
    const existing = refsByLabel.get(labelKey) ?? (key === "" ? undefined : refsByKey.get(key));
    if (existing !== undefined) {
      existing.nodes.add(nodeId);
      if (opened) existing.opened = true;
      refsByLabel.set(labelKey, existing);
      if (key !== "") refsByKey.set(key, existing);
      return;
    }
    const ref: TermRef = { key: key === "" ? labelKey : key, label, nodes: new Set<string>([nodeId]), opened };
    refsByLabel.set(labelKey, ref);
    if (key !== "") refsByKey.set(key, ref);
    allRefs.add(ref);
  };

  // 先收「打开过」的术语：它比正文标记更能代表用户真的看过（同键时 opened 会被保留）
  for (const [nodeId, state] of Object.entries(states)) {
    for (const raw of state?.termOpenedKeys ?? []) addRef(nodeId, canonicalKeyOf(raw), raw, true);
  }
  // 再收正文标记
  for (const [nodeId, node] of Object.entries(nodes)) {
    const markdown = node.content?.markdown;
    if (markdown === undefined || markdown === "") continue;
    for (const segment of splitMarkup(markdown)) {
      if (segment.type !== "term") continue;
      addRef(nodeId, segment.key, segment.displayText, false);
    }
  }

  const groups = new Map<string, TermSubjectGroup>();
  const pushTerm = (subjectId: string | undefined, label: string, term: TermEntry): void => {
    const groupKey = subjectId ?? "";
    const group = groups.get(groupKey) ?? { ...(subjectId === undefined ? {} : { subjectId }), label, terms: [] };
    group.terms.push(term);
    groups.set(groupKey, group);
  };

  for (const ref of allRefs) {
    const nodeIds = [...ref.nodes].sort();
    const difficulty = aggregateTermDifficulty(
      nodeIds
        .map((nodeId) => nodes[nodeId])
        .filter((node): node is ConceptNode => node !== undefined)
        .map((node) => difficultyOfNodeShallow(node)),
    );
    const entry: TermEntry = { key: ref.key, label: ref.label, nodeIds, opened: ref.opened, difficulty };
    const subjectIds = new Set<string>();
    for (const nodeId of nodeIds) {
      for (const subjectId of subjectIndex.subjectIdsOf.get(nodeId) ?? []) subjectIds.add(subjectId);
    }
    const ordered = [...subjectIds].sort((a, b) =>
      (subjectById.get(a)?.label ?? a).localeCompare(subjectById.get(b)?.label ?? b, 'zh-Hans-CN'),
    );
    if (ordered.length === 0) {
      pushTerm(undefined, "未归类", entry);
      continue;
    }
    for (const subjectId of ordered) pushTerm(subjectId, subjectById.get(subjectId)?.label ?? subjectId, entry);
  }

  // 组内按难度由易到难排（m06170：术语也要能按难易看），同难度再按名称，保证确定性
  const groupList = [...groups.values()].map((group) => ({
    ...group,
    terms: [...group.terms].sort(compareTermByDifficulty),
  }));
  groupList.sort((a, b) => {
    if (a.subjectId === undefined) return 1;
    if (b.subjectId === undefined) return -1;
    return a.label.localeCompare(b.label, 'zh-Hans-CN');
  });

  return { groups: groupList, total: allRefs.size };
}
