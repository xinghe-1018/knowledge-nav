/**
 * 知识树视图模型（OUTLINE §9.5 / §6.5，M3）。
 *
 * 输入是 cognitionStore 的节点 + 边 + 谱系状态，输出「树模型 + 布局输入」：
 * - 一个概念可能有多条到达路径（§6.6 parentIds 追加），树布局只能有一个父节点：
 *   取 parentIds[0]（缺失时取 type=parent 的边）作主父，其余记为 crossLinks，
 *   由 UI 画成虚线跨层引用，不参与 ELK 的树约束；
 * - 成环的数据（导入/合并/手滑）必须在这里切断，否则布局与递归都会死循环；
 * - 筛选不裁剪祖先：只看「薄弱」时仍保留根到该节点的路径，否则树会突然变成一堆孤岛。
 *
 * 本文件是纯函数（不读 store 也能用），默认参数才去读 store 快照，便于单测。
 */
import { useCognitionStore } from '@/stores/cognitionStore';
import type { CandidateBatch, CandidateItem, ConceptNode, Edge, Mastery, QuizDifficulty, UserNodeState } from '@/types';
import { buildSubjectIndex, type SubjectInfo } from '@/services/subjects';
import { clampDifficulty, estimateDifficultyByStructure, resolveNodeDifficulty, type DifficultySource } from '@/services/difficulty';

/** 树视图筛选模式（§9.5）：全部 / 学过的 / 薄弱（模糊·困惑）。 */
export type KnowledgeTreeFilter = 'all' | 'learned' | 'weak';

/**
 * 层级分类（2026-12-08 m03329 用户：「分类也要分开，大方向、小方向、大知识点、小知识点、关键词…
 * 都没有串联起来，也没有属于自己的颜色做区分」）。
 * 数据模型只有 direction/keyword/term 三种 kind，这里按「kind + 树深度」合成 5 个可见层级：
 * 大方向（方向根）/ 小方向（子方向）/ 大知识点（浅层概念）/ 小知识点（深层概念）/ 关键词（术语与末梢概念）。
 */
export type KnowledgeTier = 'major-direction' | 'minor-direction' | 'major-concept' | 'minor-concept' | 'keyword';

export const TIER_ORDER: KnowledgeTier[] = ['major-direction', 'minor-direction', 'major-concept', 'minor-concept', 'keyword'];

export function tierOfNode(node: { kind: ConceptNode['kind']; depth: number }): KnowledgeTier {
  if (node.kind === 'direction') return node.depth === 0 ? 'major-direction' : 'minor-direction';
  if (node.kind === 'term') return 'keyword';
  if (node.depth <= 1) return 'major-concept';
  if (node.depth <= 3) return 'minor-concept';
  return 'keyword';
}

export interface KnowledgeTreeNode {
  id: string;
  label: string;
  kind: ConceptNode['kind'];
  granularity: number;
  /** 可见层级分类（颜色与胶囊标签都按它走，见 tierOfNode）。 */
  tier: KnowledgeTier;
  /**
   * 难度 1–5（m06170）：模型给的优先，缺了按树深估算；
   * difficultySource 让界面如实区分「模型判断」与「按层级估算」。
   */
  difficulty: QuizDifficulty;
  difficultySource: DifficultySource;
  /** 所属学科（大方向根 id；多个 = 跨学科重叠点，m04332）。 */
  subjectIds: string[];
  /** 根 → 父 的标签路径（含自身），用于悬停提示与「这条路是怎么串起来的」。 */
  pathLabel: string;
  mastery: Mastery;
  exposure: UserNodeState['exposure'];
  confidence: number;
  hasContent: boolean;
  /** 主父节点（根为 undefined）。 */
  parentId?: string;
  depth: number;
  /** 直接子节点数（布局用：叶子优先排）。 */
  childCount: number;
  /**
   * 后代总数（不含自身，只统计当前可见/筛选后的树）。
   * 知识树用它表达「这个概念的范围有多大」：卡片尺寸与角标都按它走（OUTLINE §12.am）。
   */
  descendantCount?: number;
}

export interface KnowledgeTreeEdge {
  id: string;
  source: string;
  target: string;
}

export interface KnowledgeTreeCrossLink {
  source: string;
  target: string;
  type: Edge['type'];
}

/**
 * 跨层串联（m03813 用户：「大方向串联大知识点和小知识点，大知识点又串联小知识点…形成一个网络」）。
 * 主父边只连相邻两层，这里把「大方向 / 大知识点」与它们的深层后代也连起来：
 * 一条概念可以同时从方向、从更大的知识点被串到，多路径更利于回忆（记忆检索路径）。
 * 只做展示，不改 parentIds（树布局仍是单主父，避免布局被打散）。
 */
export interface KnowledgeTierLink {
  source: string;
  target: string;
  /** direction = 大方向直达后代；major-concept = 大知识点直达更细的知识点。 */
  via: 'direction' | 'major-concept';
}

export interface KnowledgeTreeStats {
  total: number;
  learned: number;
  weak: number;
  mastered: number;
  untouched: number;
  /** 已有候选但还没被点开的概念数（图谱里画成虚线「未看」节点，m03556）。 */
  pending: number;
}

/**
 * 「未看的延伸」（m03556）：LLM 给过候选、但用户还没点开的概念。
 * 它们不是真节点（没有内容、没有学习记录），只在图谱里以虚线挂到来源节点上，
 * 点一下才落成真节点（走 candidateSelection.openCandidatePage）。
 */
export interface KnowledgePendingNode {
  id: string;
  /** 来源节点（已存在的可见节点）。 */
  parentId: string;
  batchId: string;
  label: string;
  canonicalKey: string;
  relation: CandidateItem['relation'];
  direction: CandidateItem['direction'];
  reason: string;
  /**
   * 这个候选本身有多难（m06477 用户：「这种延伸出的知识点也要有难易标注」）。
   * 优先用 T5 给的 difficulty；老批次的候选没有这个字段时按「它会落在的层级」估算，
   * 用 difficultySource 如实区分（structure = 按层级估算，不是模型判断）。
   */
  difficulty: QuizDifficulty;
  difficultySource: DifficultySource;
}

export interface KnowledgeTree {
  nodes: KnowledgeTreeNode[];
  edges: KnowledgeTreeEdge[];
  /** 非主父的引用关系（虚线，不参与树约束）。 */
  crossLinks: KnowledgeTreeCrossLink[];
  /** 跨层串联边（细实线，不参与树约束；m03813 网络视图）。 */
  tierLinks: KnowledgeTierLink[];
  roots: string[];
  /** 本图的学科清单（m04332：数学/计算机分开成图；节点可同时属于多个学科）。 */
  subjects: SubjectInfo[];
  /** 未看的延伸概念（虚线挂在来源节点旁）。 */
  pending: KnowledgePendingNode[];
  stats: KnowledgeTreeStats;
}

export type EdgeCollection = Readonly<Record<string, Edge>> | readonly Edge[];

function edgeListOf(edges: EdgeCollection | undefined): Edge[] {
  if (edges === undefined) return [];
  return Array.isArray(edges) ? [...edges] : Object.values(edges);
}

export interface BuildKnowledgeTreeOptions {
  nodes?: Record<string, ConceptNode>;
  edges?: EdgeCollection;
  states?: Record<string, UserNodeState>;
  /** 候选批次（算「未看」节点用）；缺省读 store。 */
  batches?: Record<string, CandidateBatch>;
  filter?: KnowledgeTreeFilter;
  /** 只看某个学科（大方向根 id）：图上只剩这棵学科树（m04332「数学和计算机的图谱分开」）。 */
  subjectId?: string;
  /** 只看某节点的上下文：祖先路径 + 该节点子树（不超过 focusDepth）。 */
  focusNodeId?: string;
  /** focusNodeId 时向下展开层数（默认 2）。 */
  focusDepth?: number;
}

const WEAK_MASTERY: ReadonlySet<Mastery> = new Set<Mastery>(['blurry', 'confused']);

function isWeak(state: UserNodeState | undefined): boolean {
  return state !== undefined && WEAK_MASTERY.has(state.mastery);
}

function isLearned(state: UserNodeState | undefined): boolean {
  if (state === undefined) return false;
  return state.exposure !== 'none' || state.mastery !== 'unknown' || state.visitCount > 0;
}

/**
 * 主父表 + 跨路径引用：parentIds 优先，type=parent 的边兜底；
 * 自环与指向不存在节点的引用直接丢弃（导入脏数据不许把树搞崩）。
 */
function resolveParents(
  nodes: Record<string, ConceptNode>,
  edges: EdgeCollection,
): { parentOf: Map<string, string>; crossLinks: KnowledgeTreeCrossLink[] } {
  const parentOf = new Map<string, string>();
  const crossLinks: KnowledgeTreeCrossLink[] = [];
  const ids = Object.keys(nodes);

  const accept = (child: string, parent: string, type: Edge['type']): void => {
    if (child === parent) return;
    const existing = parentOf.get(child);
    if (existing === undefined) parentOf.set(child, parent);
    else if (existing !== parent) crossLinks.push({ source: parent, target: child, type });
  };

  for (const id of ids) {
    const node = nodes[id]!;
    for (const parentId of node.parentIds) {
      if (parentId === id || nodes[parentId] === undefined) continue;
      accept(id, parentId, 'parent');
    }
  }
  for (const edge of edgeListOf(edges)) {
    if (edge.type !== 'parent') continue;
    if (nodes[edge.from] === undefined || nodes[edge.to] === undefined) continue;
    accept(edge.to, edge.from, 'parent');
  }
  return { parentOf, crossLinks };
}

/**
 * 切断环：沿主父链上溯，遇到重复节点就把「回到已见节点」的那条父边删掉。
 * 环的成因是数据（合并/导入/手滑），不该让 UI 与布局承担。
 */
function breakCycles(parentOf: Map<string, string>): string[] {
  const cut: string[] = [];
  const ids = [...parentOf.keys(), ...[...parentOf.values()]];
  // 用「每条链独立标记」的最简写法：逐节点上溯，路径内重复即断。
  for (const id of new Set(ids)) {
    const path = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor !== undefined) {
      if (path.has(cursor)) {
        // cursor 在路径内重复出现 → parentOf.get(cursor) 是回到旧节点的边
        const parent = parentOf.get(cursor);
        if (parent !== undefined) {
          parentOf.delete(cursor);
          cut.push(cursor);
        }
        break;
      }
      path.add(cursor);
      cursor = parentOf.get(cursor);
    }
  }
  return cut;
}

function computeDepths(parentOf: Map<string, string>, ids: string[]): Map<string, number> {
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const resolve = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0; // 环已被 breakCycles 切断，这里只是防御
    visiting.add(id);
    const parent = parentOf.get(id);
    const value = parent === undefined ? 0 : resolve(parent) + 1;
    visiting.delete(id);
    depth.set(id, value);
    return value;
  };
  for (const id of ids) resolve(id);
  return depth;
}

/** 某节点的祖先路径（根 → 父，不含自身）；用于面包屑与筛选补全。 */
export function ancestorPathOf(
  nodes: Record<string, ConceptNode>,
  edges: EdgeCollection,
  nodeId: string,
): string[] {
  const { parentOf } = resolveParents(nodes, edges);
  breakCycles(parentOf);
  const path: string[] = [];
  const seen = new Set<string>([nodeId]);
  let cursor = parentOf.get(nodeId);
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    path.unshift(cursor);
    cursor = parentOf.get(cursor);
  }
  return path;
}

/**
 * 由节点/边/状态构建树模型。
 * 默认读 cognitionStore 快照；测试可直接传三个 map。
 */
export function buildKnowledgeTree(options: BuildKnowledgeTreeOptions = {}): KnowledgeTree {
  const storeSnapshot = useCognitionStore.getState();
  const nodes = options.nodes ?? storeSnapshot.nodes;
  const edges: EdgeCollection = options.edges ?? storeSnapshot.edges;
  const states = options.states ?? storeSnapshot.states;
  const batches = options.batches ?? storeSnapshot.batches;
  const filter = options.filter ?? 'all';

  const { parentOf, crossLinks } = resolveParents(nodes, edges);
  breakCycles(parentOf);
  const depthOf = computeDepths(parentOf, Object.keys(nodes));

  const childrenOf = new Map<string, string[]>();
  for (const [child, parent] of parentOf) {
    const list = childrenOf.get(parent) ?? [];
    list.push(child);
    childrenOf.set(parent, list);
  }

  // 1) 筛选种子 + 祖先补全（不许把节点从它的路径上摘下来）
  const keep = new Set<string>();
  const addWithAncestors = (id: string): void => {
    let cursor: string | undefined = id;
    while (cursor !== undefined && !keep.has(cursor)) {
      keep.add(cursor);
      cursor = parentOf.get(cursor);
    }
  };
  const allIds = Object.keys(nodes);
  const subjectIndex = buildSubjectIndex(nodes, edges);
  const subjectId = options.subjectId;
  const belongsToSubject = (id: string): boolean =>
    subjectId === undefined || (subjectIndex.subjectIdsOf.get(id) ?? []).includes(subjectId);
  if (filter === 'all') {
    for (const id of allIds) if (belongsToSubject(id)) keep.add(id);
  } else {
    for (const id of allIds) {
      if (!belongsToSubject(id)) continue;
      const state = states[id];
      if (filter === 'learned' ? isLearned(state) : isWeak(state)) addWithAncestors(id);
    }
  }
  // 选了学科时，祖先补全可能把别的学科的父节点留下（跨学科重叠点的父链）——再裁剪一次，
  // 但不许裁掉学科根自己，否则图会失去根。
  if (subjectId !== undefined) {
    for (const id of [...keep]) {
      if (!belongsToSubject(id) && id !== subjectId) keep.delete(id);
    }
    keep.add(subjectId);
  }

  // 2) 焦点：只保留「祖先路径 + 子树（focusDepth 层）」
  const focus = options.focusNodeId;
  if (focus !== undefined && nodes[focus] !== undefined) {
    const allowed = new Set<string>(ancestorPathOf(nodes, edges, focus));
    allowed.add(focus);
    const focusDepth = Math.max(0, options.focusDepth ?? 2);
    const walk = (id: string, level: number): void => {
      if (level > focusDepth) return;
      allowed.add(id);
      for (const child of childrenOf.get(id) ?? []) walk(child, level + 1);
    };
    walk(focus, 0);
    for (const id of [...keep]) if (!allowed.has(id)) keep.delete(id);
  }

  // 3) 生成节点（父节点被筛掉时，该节点视为当前树的根）
  const treeNodes: KnowledgeTreeNode[] = [];
  const visibleParent = (id: string): string | undefined => {
    let cursor = parentOf.get(id);
    const seen = new Set<string>([id]);
    while (cursor !== undefined && !seen.has(cursor)) {
      if (keep.has(cursor)) return cursor;
      seen.add(cursor);
      cursor = parentOf.get(cursor);
    }
    return undefined;
  };
  const keptIds = allIds.filter((id) => keep.has(id));
  /** 可见父链的标签路径（父被筛掉时从可见的那一层起算，与树的实际形状一致）。 */
  const pathLabelsOf = (id: string, parentId: string | undefined, seen: Set<string>): string => {
    const own = nodes[id]?.label ?? id;
    if (parentId === undefined || seen.has(parentId)) return own;
    seen.add(parentId);
    return pathLabelsOf(parentId, visibleParent(parentId), seen) + ' › ' + own;
  };
  for (const id of keptIds) {
    const node = nodes[id]!;
    const state = states[id];
    const parentId = visibleParent(id);
    const childCount = (childrenOf.get(id) ?? []).filter((child) => keep.has(child)).length;
    const depth = parentId === undefined ? 0 : (depthOf.get(id) ?? 0);
    const difficulty = resolveNodeDifficulty(node, depth);
    treeNodes.push({
      id,
      label: node.label,
      kind: node.kind,
      granularity: node.granularity,
      tier: tierOfNode({ kind: node.kind, depth }),
      difficulty: difficulty.level,
      difficultySource: difficulty.source,
      subjectIds: subjectIndex.subjectIdsOf.get(id) ?? [],
      pathLabel: pathLabelsOf(id, parentId, new Set<string>([id])),
      mastery: state?.mastery ?? 'unknown',
      exposure: state?.exposure ?? 'none',
      confidence: state?.confidence ?? 0,
      hasContent: node.content !== undefined,
      ...(parentId === undefined ? {} : { parentId }),
      depth,
      childCount,
    });
  }

  // 可见子节点表 → 后代总数（§12.am：「哪个范围最大」要能一眼看出来）
  const visibleChildren = new Map<string, string[]>();
  for (const node of treeNodes) {
    if (node.parentId === undefined) continue;
    const list = visibleChildren.get(node.parentId) ?? [];
    list.push(node.id);
    visibleChildren.set(node.parentId, list);
  }
  const descendantMemo = new Map<string, number>();
  const countDescendants = (id: string): number => {
    const cached = descendantMemo.get(id);
    if (cached !== undefined) return cached;
    let total = 0;
    for (const child of visibleChildren.get(id) ?? []) total += 1 + countDescendants(child);
    descendantMemo.set(id, total);
    return total;
  };
  for (const node of treeNodes) node.descendantCount = countDescendants(node.id);

  const idSet = new Set(treeNodes.map((node) => node.id));
  const visibleCrossLinks = crossLinks.filter((link) => idSet.has(link.source) && idSet.has(link.target));

  // 跨层串联（m03813）：沿可见主父链上溯，把「大方向」和「大知识点」直接连到更深的节点。
  // 只连概念类目标（跳过方向与自己的直接父节点），免得和主干边重复。
  const tierById = new Map(treeNodes.map((node) => [node.id, node.tier]));
  const tierLinks: KnowledgeTierLink[] = [];
  const tierLinkKeys = new Set<string>();
  // 同一对节点已经作为交叉引用画过虚线，就不再补细实线（避免两条线叠在一起）
  for (const link of visibleCrossLinks) tierLinkKeys.add(link.source + '->' + link.target);
  const pushTierLink = (source: string, target: string, via: KnowledgeTierLink['via']): void => {
    if (source === target) return;
    const key = source + '->' + target;
    if (tierLinkKeys.has(key)) return;
    tierLinkKeys.add(key);
    tierLinks.push({ source, target, via });
  };
  for (const node of treeNodes) {
    if (node.parentId === undefined) continue;
    if (node.tier === 'major-direction' || node.tier === 'minor-direction') continue;
    let directionSource: string | undefined;
    let majorSource: string | undefined;
    let cursor: string | undefined = node.parentId;
    const seen = new Set<string>([node.id]);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const tier = tierById.get(cursor);
      if (tier === undefined) break; // 祖先被筛掉：不在可见树上，不连
      if (directionSource === undefined && (tier === 'major-direction' || tier === 'minor-direction')) directionSource = cursor;
      if (majorSource === undefined && tier === 'major-concept') majorSource = cursor;
      cursor = parentOf.get(cursor);
    }
    if (directionSource !== undefined && directionSource !== node.parentId) pushTierLink(directionSource, node.id, 'direction');
    if (majorSource !== undefined && majorSource !== node.parentId) pushTierLink(majorSource, node.id, 'major-concept');
  }

  // 4) 未看的延伸（m03556）：每个可见节点只看最新一批候选，取「还没落成节点」的概念。
  //    限制：每个节点 ≤3 个、全树 ≤12 个，避免幽灵点淹没真树。
  const existingKeys = new Set<string>();
  for (const node of Object.values(nodes)) existingKeys.add(node.canonicalKey);
  const latestBatchOf = new Map<string, CandidateBatch>();
  for (const batch of Object.values(batches)) {
    const previous = latestBatchOf.get(batch.parentNodeId);
    if (previous === undefined || batch.generatedAt >= previous.generatedAt) latestBatchOf.set(batch.parentNodeId, batch);
  }
  const pending: KnowledgePendingNode[] = [];
  const pendingKeys = new Set<string>();
  const depthById = new Map(treeNodes.map((node) => [node.id, node.depth]));
  const PENDING_PER_NODE = 2;
  const PENDING_LIMIT = 8;
  for (const parentId of [...latestBatchOf.keys()].sort()) {
    if (!idSet.has(parentId)) continue;
    const batch = latestBatchOf.get(parentId);
    if (batch === undefined) continue;
    let taken = 0;
    for (const item of batch.items) {
      if (pending.length >= PENDING_LIMIT || taken >= PENDING_PER_NODE) break;
      const key = item.canonicalKey;
      if (existingKeys.has(key) || pendingKeys.has(key)) continue;
      pendingKeys.add(key);
      taken += 1;
      pending.push({
        id: 'pending:' + batch.id + ':' + key,
        parentId,
        batchId: batch.id,
        label: item.label,
        canonicalKey: key,
        relation: item.relation,
        direction: item.direction,
        reason: item.reason,
        difficulty:
          item.difficulty === undefined
            ? estimateDifficultyByStructure({ kind: 'keyword', depth: (depthById.get(parentId) ?? 0) + 1 })
            : clampDifficulty(item.difficulty),
        difficultySource: item.difficulty === undefined ? 'structure' : 'model',
      });
    }
  }

  const roots = treeNodes.filter((node) => node.parentId === undefined).map((node) => node.id);
  const treeEdges: KnowledgeTreeEdge[] = treeNodes
    .filter((node): node is KnowledgeTreeNode & { parentId: string } => node.parentId !== undefined)
    .map((node) => ({ id: 'parent:' + node.parentId + '-' + node.id, source: node.parentId, target: node.id }));

  const stats: KnowledgeTreeStats = {
    total: treeNodes.length,
    learned: treeNodes.filter((node) => isLearned(states[node.id])).length,
    weak: treeNodes.filter((node) => isWeak(states[node.id])).length,
    mastered: treeNodes.filter((node) => node.mastery === 'applied' || node.mastery === 'understood').length,
    untouched: treeNodes.filter((node) => !isLearned(states[node.id])).length,
    pending: pending.length,
  };

  return { nodes: treeNodes, edges: treeEdges, crossLinks: visibleCrossLinks, tierLinks, roots, subjects: subjectIndex.subjects, pending, stats };
}
