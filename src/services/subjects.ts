/**
 * 学科（大方向）归属：把一个知识点标到它所属的学科上，并找出「一门知识被多个学科共用」的重叠点。
 *
 * 背景（2026-12-09 用户 m04332）：「学科之间要分开记录知识图谱，比如数学和计算机的图谱就需要分开，
 * 但是这两个学科同时覆盖的部分就需要有一个在这里面的提示，告诉用户这个知识点和其他另一个学科有重叠」。
 *
 * 数据层没有单独的学科表：一个学科 = 一棵「大方向」根节点（kind=direction 且没有父节点）下面的整棵子树。
 * 一个概念可以被多个学科同时引用（parentIds 里同时挂着「数学」和「计算机」下的节点，§6.6 合并同键节点时天然发生），
 * 因此这里给每个节点算「它属于哪些学科」，多于是重叠点。
 *
 * 纯函数：不读 store，便于单测与导入合并后的重算。
 */
import type { ConceptNode, Edge } from '@/types';

export interface SubjectInfo {
  /** 学科根节点 id（同时是稳定键）。 */
  id: string;
  label: string;
  /** 属于该学科的节点 id（含学科根自己）。 */
  nodeIds: string[];
}

export interface SubjectIndex {
  /** 按名称排序的学科列表（空学科也会列出：根节点在就算一个学科）。 */
  subjects: SubjectInfo[];
  /** 节点 → 所属学科 id（按 subjects 顺序，可能为空 = 未归类）。 */
  subjectIdsOf: Map<string, string[]>;
  /** 节点 → 学科显示名（顺序同 subjectIdsOf）。 */
  subjectLabelsOf: Map<string, string[]>;
}

export type NodeCollection = Readonly<Record<string, ConceptNode>> | readonly ConceptNode[];
export type EdgeCollection = Readonly<Record<string, Edge>> | readonly Edge[];

function nodeListOf(nodes: NodeCollection | undefined): ConceptNode[] {
  if (nodes === undefined) return [];
  return Array.isArray(nodes) ? [...nodes] : Object.values(nodes);
}

function edgeListOf(edges: EdgeCollection | undefined): Edge[] {
  if (edges === undefined) return [];
  return Array.isArray(edges) ? [...edges] : Object.values(edges);
}

/** 父表：parentIds 优先，type=parent 的边补齐；忽略自环与不存在的引用（脏导入不许把图搞崩）。 */
function parentsOf(nodes: Map<string, ConceptNode>, edges: EdgeCollection | undefined): Map<string, string[]> {
  const parents = new Map<string, string[]>();
  const add = (child: string, parent: string): void => {
    if (child === parent || !nodes.has(parent)) return;
    const list = parents.get(child) ?? [];
    if (!list.includes(parent)) list.push(parent);
    parents.set(child, list);
  };
  for (const node of nodes.values()) {
    for (const parentId of node.parentIds) add(node.id, parentId);
  }
  for (const edge of edgeListOf(edges)) {
    if (edge.type !== 'parent') continue;
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    add(edge.to, edge.from);
  }
  return parents;
}

/**
 * 建索引：先找学科根（direction 且无父），再对每个节点上溯收集它挂在哪几个学科下。
 * 成环数据用 visiting 集合截断，不会死循环。
 */
export function buildSubjectIndex(nodesInput: NodeCollection, edges?: EdgeCollection): SubjectIndex {
  const list = nodeListOf(nodesInput);
  const nodeMap = new Map(list.map((node) => [node.id, node]));
  const parents = parentsOf(nodeMap, edges);

  const rootIds = list
    .filter((node) => node.kind === 'direction' && (parents.get(node.id)?.length ?? 0) === 0)
    .map((node) => node.id)
    .sort((a, b) => (nodeMap.get(a)!.label).localeCompare(nodeMap.get(b)!.label, 'zh-Hans-CN'));

  const memo = new Map<string, string[]>();
  const resolve = (id: string, visiting: Set<string>): string[] => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return []; // 成环：这一支不算归属
    visiting.add(id);
    const own = nodeMap.get(id);
    const found = new Set<string>();
    if (own !== undefined && own.kind === 'direction' && (parents.get(id)?.length ?? 0) === 0) found.add(id);
    for (const parentId of parents.get(id) ?? []) {
      for (const rootId of resolve(parentId, visiting)) found.add(rootId);
    }
    visiting.delete(id);
    const result = rootIds.filter((rootId) => found.has(rootId));
    memo.set(id, result);
    return result;
  };

  const subjectIdsOf = new Map<string, string[]>();
  const subjectLabelsOf = new Map<string, string[]>();
  const nodeIdsBySubject = new Map<string, string[]>(rootIds.map((rootId) => [rootId, []]));
  for (const node of list) {
    const ids = resolve(node.id, new Set<string>());
    subjectIdsOf.set(node.id, ids);
    subjectLabelsOf.set(node.id, ids.map((rootId) => nodeMap.get(rootId)!.label));
    for (const rootId of ids) nodeIdsBySubject.get(rootId)!.push(node.id);
  }

  // 兜底：沿父链找不到学科的节点（候选里非 subtopic 落成的「相关/前置」节点、历史孤儿），
  // 如果它和某个学科的知识点之间有任意类型的关系边，就归到那门学科——
  // 否则它们只会出现在「全部学科」里，单独看一门学科时凭空消失。
  const adjacency = new Map<string, Set<string>>();
  const link = (a: string, b: string): void => {
    if (!nodeMap.has(a) || !nodeMap.has(b) || a === b) return;
    const setA = adjacency.get(a) ?? new Set<string>();
    setA.add(b);
    adjacency.set(a, setA);
    const setB = adjacency.get(b) ?? new Set<string>();
    setB.add(a);
    adjacency.set(b, setB);
  };
  for (const edge of edgeListOf(edges)) link(edge.from, edge.to);
  let changed = true;
  let guard = 0;
  while (changed && guard <= nodeMap.size) {
    changed = false;
    guard += 1;
    for (const node of list) {
      const current = subjectIdsOf.get(node.id) ?? [];
      if (current.length > 0) continue;
      const found = new Set<string>();
      for (const neighborId of adjacency.get(node.id) ?? []) {
        for (const rootId of subjectIdsOf.get(neighborId) ?? []) found.add(rootId);
      }
      if (found.size === 0) continue;
      const next = rootIds.filter((rootId) => found.has(rootId));
      subjectIdsOf.set(node.id, next);
      subjectLabelsOf.set(node.id, next.map((rootId) => nodeMap.get(rootId)!.label));
      for (const rootId of next) {
        const bucket = nodeIdsBySubject.get(rootId);
        if (bucket !== undefined && !bucket.includes(node.id)) bucket.push(node.id);
      }
      changed = true;
    }
  }

  const subjects: SubjectInfo[] = rootIds.map((rootId) => ({
    id: rootId,
    label: nodeMap.get(rootId)!.label,
    nodeIds: nodeIdsBySubject.get(rootId) ?? [],
  }));
  return { subjects, subjectIdsOf, subjectLabelsOf };
}

/**
 * 重叠提示文案：给定节点与它所在的某个学科，列出「另外还属于哪些学科」。
 * 只回显示名；没有重叠回空数组。
 */
export function overlapSubjectsOf(index: SubjectIndex, nodeId: string, currentSubjectId?: string): string[] {
  const labels = index.subjectLabelsOf.get(nodeId) ?? [];
  const ids = index.subjectIdsOf.get(nodeId) ?? [];
  return labels.filter((_label, i) => currentSubjectId === undefined || ids[i] !== currentSubjectId);
}
