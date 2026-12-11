/**
 * 知识树 → React Flow 布局模型（M11.2 从 pages/TreePage.tsx 抽出来的纯计算层）。
 *
 * 为什么单独成文件：这些计算要能进 Web Worker（src/workers/retrieval.worker.ts）跑，
 * 所以本文件**不许 import 任何浏览器 / React / Dexie 模块**——只有类型 + 纯函数 +
 * forceLayout / treeLayout / knowledgeTree 这三个纯服务。
 *
 * 输入：buildKnowledgeTree 产出的 KnowledgeTree；输出：LayoutState（React Flow 的 nodes/edges
 * 原始数据 + 画布尺寸）。悬停态**不在这里**：M11.3 起悬停交给 CSS（容器 data-hover-id 派生的
 * data-neighbour / data-hovered），布局模型只描述「画哪些点、连哪些线」。
 */
import type { Mastery, NodeKind, QuizDifficulty } from '@/types';
import {
  tierOfNode, type KnowledgeTree, type KnowledgeTier,
} from '@/services/knowledgeTree';
import { forceLayoutGraph, type ForceLink, type ForceNode } from '@/services/forceLayout';
import { layoutTreeByDifficulty } from '@/services/treeLayout';
import type { DifficultySource } from '@/services/difficulty';

/**
 * 五个层级的颜色与标签（m03329：用户要「分类分开 + 每个分类有自己的颜色」）。
 * 颜色同时用于：卡片左侧色条、层级胶囊、主干边（父→子按子层级着色）、图例与缩略图。
 */
export const TIER_META: Record<KnowledgeTier, { label: string; color: string; soft: string; hint: string }> = {
  'major-direction': { label: '大方向', color: '#2563eb', soft: '#2563eb1f', hint: '入口选的大方向，例如「计算机」' },
  'minor-direction': { label: '小方向', color: '#0e7490', soft: '#0e74901f', hint: '大方向下面的子领域，例如「人工智能」' },
  'major-concept': { label: '大知识点', color: '#7c3aed', soft: '#7c3aed1f', hint: '方向下的第一层概念，范围大、还能往下钻' },
  'minor-concept': { label: '小知识点', color: '#b45309', soft: '#b453091f', hint: '再往里钻的具体知识点' },
  keyword: { label: '关键词', color: '#57534e', soft: '#57534e1f', hint: '术语与末梢关键词，基本就是叶子' },
};
/** 颜色只表示「这是什么层级的知识点」（m03677 用户改令：颜色代表类型，不随看没看过变化）。 */
export const tierColor = (tier: KnowledgeTier): string => TIER_META[tier].color;

export type ConceptData = {
  label: string;
  mastery: Mastery;
  kind: NodeKind;
  /** 层级深度：0 = 根/方向节点，越深越小（对应树布局的层级；m02962「看不出先后」）。 */
  depth: number;
  /** 后代总数 = 这个概念的范围大小（0 = 叶子）。 */
  scope: number;
  /** 层级分类（节点颜色 = 它；m03677：颜色代表类型，与看没看过无关）。 */
  tier: KnowledgeTier;
  /** 难度 1–5（m06170）：节点上挂五格难度刻度，图可按它排序。 */
  difficulty: QuizDifficulty;
  /** model = 模型判断；structure = 按层级估算（悬停提示里如实说明）。 */
  difficultySource: DifficultySource;
  /** 是否打开过：只影响「实心/空心」与线型，绝不影响颜色（m03677）。 */
  seen: boolean;
  /** 根 → 自身 的标签路径，悬停时告诉用户「这条线是怎么串起来的」。 */
  path?: string;
  /** 跨学科重叠（m04332）：这个知识点同时属于的另一门学科名，已用「、」拼成字符串——
   *  M11.3 要求节点 props 只含原始值（memo 浅比较才稳定），所以不传数组。 */
  overlapSubjects?: string;
  /** 跨学科提示胶囊上的短文案（「跨学科」或「也属数学」）。 */
  overlapBadge?: string;
  /** 搜索命中高亮（主线程按 hitIds 覆写）。 */
  hit?: boolean;
  /** 搜索/筛选导致的不命中淡出（主线程覆写，与悬停无关）。 */
  dim?: boolean;
  quizGap?: number;
  /** 点了「回到上次学习点」之后的高亮脉冲（m07036）：只是临时视觉，不落库。 */
  flash?: boolean;
};

export type PendingData = {
  label: string;
  relation: string;
  batchId: string;
  key: string;
  /** 来源节点 id：悬停时用它把幽灵点和出处连起来（m05256）。 */
  sourceId?: string;
  /** 未看的候选也按「它将来会落在哪一层」上色，颜色语义与真节点一致（m03677）。 */
  tier: KnowledgeTier;
  /** 候选的难度：模型给的或按层级估算的（m06477 起幽灵点也一定带刻度）。 */
  difficulty: QuizDifficulty;
  /** 模型判断 / 按层级估算——标题里如实说明。 */
  difficultySource: DifficultySource;
};

/** 「由易到难」视图的难度横带标尺（m06170）：让「上易下难」不用靠猜。 */
export type BandData = { level: QuizDifficulty; count: number; dim?: boolean };

/** 量标签宽度：中文按字号宽度算，拉丁字符按 0.56 倍估（宁可算宽一点，也不让标签被截断）。 */
export function estimateTextWidth(label: string, fontSize: number): number {
  let width = 0;
  for (const char of label) width += /[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(char) ? fontSize : fontSize * 0.56;
  return Math.ceil(width);
}

/**
 * 「看过」的状态图标宽度（m05288：不再写「未看」，改用视觉表达）。
 * m05540 用户：「没打开过的就已经是空心圆了，就不需要没看过的图标了」——
 * 所以没看过的点只靠空心虚线圆表达，不占图标位；看过的点才在后面挂一个小眼睛。
 */
export const STATE_ICON_WIDTH = 15;
/** 难度刻度（5 根竖条）的占位宽度 + 与标签的间距（必须与 DifficultyMeter xs 尺寸同源）。 */
export const DIFFICULTY_METER_WIDTH = 21;

export function conceptBoxOf(data: ConceptData): { width: number; height: number } {
  const fontSize = data.depth === 0 ? 14 : data.depth === 1 ? 13 : 12.5;
  const dot = 10 + (data.depth === 0 ? 4 : data.depth === 1 ? 2 : 0) + Math.min(6, Math.round(Math.sqrt(data.scope) * 2));
  const quizWidth = data.quizGap !== undefined && data.quizGap > 0 ? 34 : 0;
  const overlapWidth = data.overlapBadge !== undefined ? estimateTextWidth(data.overlapBadge, 10) + 10 : 0;
  const stateIconWidth = data.seen ? STATE_ICON_WIDTH : 0;
  const difficultyWidth = DIFFICULTY_METER_WIDTH;
  return {
    width: Math.min(320, Math.max(80, 14 + dot + 6 + estimateTextWidth(data.label, fontSize) + 10 + difficultyWidth + stateIconWidth + quizWidth + overlapWidth)),
    height: 28,
  };
}

export type SortMode = 'hierarchy' | 'difficulty';

export interface LayoutState {
  /** concept 节点带 ConceptData，pending 是「未看」幽灵点（m03556）。 */
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  /**
   * 过滤前的完整边表（三类都在）。悬停邻域必须用它算，不能用 edges：
   * 「由易到难」视图会把 pending 边整批丢掉（幽灵点不渲染），一个只有候选子节点的根节点
   * 在 edges 里就是孤点 → 悬停它时邻域只有自己、边一条也没有，画面毫无反馈
   * （用户 m10313「某个条件下鼠标放在节点上不会高亮相关节点」，实测该模式 hover 前后 DOM 完全一致）。
   */
  allEdges: LayoutEdge[];
  engine: 'force' | 'difficulty';
  width: number;
  height: number;
}

/*
 * 布局产物是 postMessage 的载荷，必须 structuredClone 可克隆：
 * 只允许 string / number / boolean / 数组 / 普通对象。React Flow 的 Node/Edge 类型是宽松的
 * （style 允许 CSSProperties、data 允许任意值），所以这里收紧成自己的最小形状——
 * 谁往 data 里塞函数/class/React 元素，tsc 立刻报。
 */
export interface LayoutNode {
  id: string;
  type: 'concept' | 'pending' | 'band';
  position: { x: number; y: number };
  style: { width: number; height: number };
  data: ConceptData | PendingData | BandData;
  draggable?: boolean;
  selectable?: boolean;
  connectable?: boolean;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  type: 'straight';
  className: 'kn-edge-parent' | 'kn-edge-related' | 'kn-edge-pending';
  data: { kind: 'parent' | 'related' | 'pending' };
  style: { stroke: string; strokeWidth: number; opacity: number; strokeDasharray?: string };
}
/**
 * 树模型 → 可渲染的节点/边 + 画布尺寸。
 *
 * 逻辑与 M10 版 TreePage.buildFlow 完全一致（只把两处 O(n²) 的 `.find` 换成 Map 查表，
 * 2000 节点时 20ms → <1ms，输出逐字段相同）：
 * - hierarchy：力导向（forceLayoutGraph）铺开，主干边之外把 crossLinks 也画成临时关联边；
 * - difficulty：按难度分 5 条横带（layoutTreeByDifficulty），左侧留 78px 标尺带，幽灵点不参与。
 */
export function buildTreeFlow(
  tree: KnowledgeTree,
  subjectId?: string,
  sortMode: SortMode = 'hierarchy',
): LayoutState {
  const conceptData = new Map<string, ConceptData>();
  const flowNodes: LayoutNode[] = [];
  const forceNodes: ForceNode[] = [];
  const forceLinks: ForceLink[] = [];
  const edges: LayoutEdge[] = [];
  const tierById = new Map(tree.nodes.map((node) => [node.id, node.tier]));
  const nodeById = new Map(tree.nodes.map((node) => [node.id, node]));
  const colorOf = (id: string): string => {
    const tier = tierById.get(id);
    return tier === undefined ? 'var(--color-muted)' : tierColor(tier);
  };
  const isSeen = (id: string): boolean => {
    const state = nodeById.get(id);
    if (state === undefined) return false;
    return state.exposure !== 'none' || state.mastery !== 'unknown';
  };

  const subjectLabelById = new Map(tree.subjects.map((subject) => [subject.id, subject.label]));
  for (const node of tree.nodes) {
    // 跨学科重叠（m04332）：节点挂在多个学科下时给它挂提示胶囊；
    // 选了某个学科时只提「另外的学科」，全图视图里就笼统写「跨学科」。
    const labels = node.subjectIds.map((id) => subjectLabelById.get(id) ?? id);
    const others = subjectId === undefined ? labels : labels.filter((label) => label !== subjectLabelById.get(subjectId));
    const overlap = labels.length >= 2 ? (subjectId === undefined ? labels : others) : [];
    const overlapBadge = overlap.length === 0
      ? undefined
      : subjectId === undefined ? '跨学科' : '也属' + overlap.join('·');
    const data: ConceptData = {
      label: node.label,
      mastery: node.mastery,
      kind: node.kind,
      depth: node.depth,
      scope: node.descendantCount ?? 0,
      tier: node.tier,
      difficulty: node.difficulty,
      difficultySource: node.difficultySource,
      seen: isSeen(node.id),
      path: node.pathLabel,
      ...(overlap.length > 0 ? { overlapSubjects: overlap.join('、'), overlapBadge } : {}),
    };
    conceptData.set(node.id, data);
    const box = conceptBoxOf(data);
    flowNodes.push({
      id: node.id,
      type: 'concept',
      position: { x: 0, y: 0 },
      style: { width: box.width, height: box.height },
      data,
    });
    forceNodes.push({ id: node.id, width: box.width, height: box.height, level: node.depth });
  }

  // 边分三类（用户 m05256：「线又乱又连不对」——上一版把所有关系同时画在图上）：
  // ① 主干 parent：父 → 子，永远画。这是唯一的层级事实，也是画面里唯一常驻的线。
  // ② 关联 related：多父路径等交叉引用，默认不画；鼠标停在一个点上才画出它的关联线。
  // ③ 未看 pending：连到幽灵点，同样悬停才画。
  for (const edge of tree.edges) {
    edges.push({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: 'straight',
      className: 'kn-edge-parent',
      data: { kind: 'parent' },
      style: { stroke: colorOf(edge.target), strokeWidth: 1.4, opacity: 0.55 },
    });
    forceLinks.push({ source: edge.source, target: edge.target, length: 168, strength: 0.055 });
  }
  const relatedPairs = new Set<string>();
  for (const link of tree.crossLinks) {
    const pair = link.source + '->' + link.target;
    if (link.source === link.target || relatedPairs.has(pair)) continue;
    relatedPairs.add(pair);
    edges.push({
      id: 'cross:' + link.source + '-' + link.target,
      source: link.source,
      target: link.target,
      type: 'straight',
      className: 'kn-edge-related',
      data: { kind: 'related' },
      style: { stroke: 'var(--color-muted)', strokeWidth: 1, opacity: 0.5 },
    });
    forceLinks.push({ source: link.source, target: link.target, length: 200, strength: 0.02 });
  }

  for (const pending of tree.pending) {
    const parentDepth = nodeById.get(pending.parentId)?.depth ?? 0;
    const tier = tierOfNode({ kind: 'keyword', depth: parentDepth + 1 });
    const fontSize = 12;
    const difficultyWidth = DIFFICULTY_METER_WIDTH + 6;
    const width = Math.min(220, Math.max(96, 14 + 12 + 6 + estimateTextWidth(pending.label, fontSize) + 10 + difficultyWidth));
    flowNodes.push({
      id: pending.id,
      type: 'pending',
      position: { x: 0, y: 0 },
      style: { width, height: 26 },
      data: { label: pending.label, relation: pending.relation, batchId: pending.batchId, key: pending.canonicalKey, tier, sourceId: pending.parentId, difficulty: pending.difficulty, difficultySource: pending.difficultySource },
    });
    forceNodes.push({ id: pending.id, width, height: 26, level: parentDepth + 1 });
    edges.push({
      id: 'pending-edge:' + pending.id,
      source: pending.parentId,
      target: pending.id,
      type: 'straight',
      className: 'kn-edge-pending',
      data: { kind: 'pending' },
      style: { stroke: 'var(--color-muted)', strokeWidth: 1, strokeDasharray: '3 4', opacity: 0.6 },
    });
    // 幽灵点收紧到出处附近（原来 110/0.05 太松，散得到处都是，虚线跨半个画布）
    forceLinks.push({ source: pending.parentId, target: pending.id, length: 84, strength: 0.16 });
  }

  // 「由易到难」视图（m06170）：不再用力导向，改按难度分 5 条横带、带内按树的先序排列，
  // 这样「从上到下 = 由易到难」是能直接读出来的顺序；幽灵点不参与（它们还没落成节点）。
  if (sortMode === 'difficulty') {
    const conceptNodes = flowNodes.filter((node) => node.type === 'concept');
    const conceptIds = new Set(conceptNodes.map((node) => node.id));
    const difficultyLayout = layoutTreeByDifficulty(tree, {
      measure: (treeNode) => conceptBoxOf(conceptData.get(treeNode.id) ?? { label: treeNode.label, mastery: 'unknown', kind: 'keyword', depth: treeNode.depth, scope: 0, tier: treeNode.tier, difficulty: treeNode.difficulty, difficultySource: treeNode.difficultySource, seen: false }),
    });
    // 左侧留一条标尺带：5 条横带各写一个难度档名，读者一眼就知道「上易下难」。
    const LABEL_GAP = 78;
    for (const node of conceptNodes) {
      const box = difficultyLayout.positions[node.id];
      if (box !== undefined) node.position = { x: box.x + LABEL_GAP, y: box.y };
    }
    const bandNodes: LayoutNode[] = difficultyLayout.bands.map((band) => ({
      id: 'band-' + band.level,
      type: 'band',
      position: { x: 2, y: band.y + 14 },
      style: { width: 68, height: 18 },
      draggable: false,
      selectable: false,
      connectable: false,
      data: { level: band.level, count: band.nodeIds.length },
    }));
    const keptEdges = edges.filter((edge) => conceptIds.has(edge.source) && conceptIds.has(edge.target));
    return {
      nodes: [...conceptNodes, ...bandNodes],
      edges: keptEdges,
      allEdges: edges,
      engine: 'difficulty',
      width: difficultyLayout.width + LABEL_GAP + 12,
      height: difficultyLayout.height,
    };
  }

  const positioned = forceLayoutGraph(forceNodes, forceLinks);
  for (const node of flowNodes) {
    const box = positioned.positions[node.id];
    if (box !== undefined) node.position = { x: box.x, y: box.y };
  }
  return { nodes: flowNodes, edges, allEdges: edges, engine: 'force', width: positioned.width, height: positioned.height };
}