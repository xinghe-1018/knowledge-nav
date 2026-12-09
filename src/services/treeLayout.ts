/**
 * 知识树布局（OUTLINE §9.5 / §16，M3）：ELK mrtree 布局，失败降级为本地 tidy 布局。
 *
 * 为什么要这一层而不是在组件里塞 ELK：布局是纯计算（节点尺寸 → 坐标），放服务层可单测、
 * 可缓存，也避免每次渲染重建 ELK 实例。ELK 不可用（CSP/worker/依赖缺失）时降级布局仍要
 * 保证「父居中、子按序、不重叠」，否则树会糊成一团。
 */
import type { KnowledgeTree, KnowledgeTreeNode } from '@/services/knowledgeTree';
import { DIFFICULTY_LEVELS } from '@/services/difficulty';
import type { QuizDifficulty } from '@/types';

export interface TreeNodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TreeLayout {
  positions: Record<string, TreeNodeBox>;
  engine: 'elk' | 'fallback';
  width: number;
  height: number;
}

export interface TreeLayoutOptions {
  /** 节点默认高度（§9.5 树节点卡片）。 */
  nodeHeight?: number;
  /** 横向最小宽度 / 最大宽度（label 越长越宽，但不超过上限）。 */
  minWidth?: number;
  maxWidth?: number;
  /** 同级横向间距 / 层间纵向间距。 */
  horizontalGap?: number;
  verticalGap?: number;
  /** 强制降级布局（测试/无 ELK 环境）。 */
  forceFallback?: boolean;
}

const DEFAULT_NODE_HEIGHT = 46;
/** 根/方向节点更高一点：一眼看出「这是整棵树的起点」。 */
const DEFAULT_ROOT_HEIGHT = 58;
const DEFAULT_MIN_WIDTH = 148;
const DEFAULT_MAX_WIDTH = 320;
/** 同级间距 / 层间距：2026-12-08 用户反馈「太挤了」后放宽（原 24 / 56，卡片会贴在一起）。 */
const DEFAULT_H_GAP = 56;
const DEFAULT_V_GAP = 108;

/**
 * 卡片内部排版常量 —— 必须与 TreePage 的 ConceptNode 一致。
 * 之前布局用「em×15+52」估算、DOM 又写死 minWidth 150，两边不一致，
 * 结果是节点按 104px 排布、实际画出 150px，同层卡片互相压住（§12.am 根因之一）。
 */
export const CARD_METRICS = {
  paddingX: 12,
  dot: 9,
  gap: 8,
  icon: 14,
  badge: 26,
  badgeGap: 6,
  /** 层级胶囊（大方向/小方向/大知识点/小知识点/关键词）：颜色分类的可见载体（m03329）。 */
  tier: 52,
} as const;

/** 深度决定字号：根最大、越深越小，配合卡片高度形成层级（§12.am）。 */
export function fontSizeOfDepth(depth: number): number {
  if (depth <= 0) return 16;
  if (depth === 1) return 14;
  return 13;
}

/** 估算节点尺寸：按中文字符宽度估（中文 1em、其他 0.55em，与 §9 卡片一致），夹在 min/max 之间。 */
export function measureTreeNode(node: KnowledgeTreeNode, opts: TreeLayoutOptions = {}): TreeNodeBox {
  const depth = node.depth;
  const height = opts.nodeHeight ?? (depth <= 0 ? DEFAULT_ROOT_HEIGHT : DEFAULT_NODE_HEIGHT);
  const minWidth = opts.minWidth ?? DEFAULT_MIN_WIDTH;
  const maxWidth = opts.maxWidth ?? DEFAULT_MAX_WIDTH;
  let em = 0;
  for (const char of node.label) em += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? 1 : 0.55;
  // 内容宽度：左右内边距 + 掌握度圆点 + 间距 + 文字 + 间距 + 类型图标 +（有后代时的范围角标）
  const scope = node.descendantCount ?? node.childCount;
  const badge = scope > 0;
  // 层级胶囊一直显示（根节点也标「大方向」），它是颜色分类的文字锚点
  const tierWidth = CARD_METRICS.tier;
  // 中文方块字实际 Advance 约为 1em，再加 1px/字抗锯齿 + 16px 斜接余量：
  // 之前按「em×15+52」估，卡片宽度正好差 6–8px，标签被挤成「计…」（2026-12-08 实测 labelScrollW 45 > clientW 39）。
  const labelWidth = Math.ceil(em * (fontSizeOfDepth(depth) + 1)) + 16;
  // 范围越大卡片越宽（+N / ↓N 角标只是点缀，卡片本身的体量才是「哪个范围大」的第一信号）
  const scopeBoost = scope > 0 ? Math.min(72, Math.round(Math.log2(1 + scope) * 18)) : 0;
  const contentWidth =
    CARD_METRICS.paddingX * 2 +
    CARD_METRICS.dot +
    CARD_METRICS.gap +
    labelWidth +
    CARD_METRICS.gap +
    tierWidth +
    CARD_METRICS.gap +
    CARD_METRICS.icon +
    (badge ? CARD_METRICS.badgeGap + CARD_METRICS.badge : 0) +
    scopeBoost;
  const width = Math.min(maxWidth, Math.max(minWidth, Math.round(contentWidth)));
  return { x: 0, y: 0, width, height };
}

interface ElkResult {
  id?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkResult[];
}

/** 按「父节点 + 子 label」排序边：保证同层兄弟的左右顺序稳定可读（中文按拼音）。 */
function sortedTreeEdges(tree: KnowledgeTree): KnowledgeTree['edges'] {
  const labelOf = new Map(tree.nodes.map((node) => [node.id, node.label]));
  return [...tree.edges].sort((a, b) => {
    if (a.source !== b.source) return a.source < b.source ? -1 : 1;
    return (labelOf.get(a.target) ?? '').localeCompare(labelOf.get(b.target) ?? '', 'zh-Hans-CN');
  });
}

/** ELK mrtree 布局；任一步失败返回 undefined（由调用方降级）。 */
async function layoutWithElk(tree: KnowledgeTree, opts: TreeLayoutOptions): Promise<TreeLayout | undefined> {
  try {
    const module = (await import('elkjs/lib/elk.bundled.js')) as unknown as {
      default: new () => { layout: (graph: unknown) => Promise<ElkResult> };
    };
    const ElkConstructor = module.default;
    const elk = new ElkConstructor();

    const boxes = new Map<string, TreeNodeBox>();
    for (const node of tree.nodes) boxes.set(node.id, measureTreeNode(node, opts));

    // ELK mrtree 由 edges 推导树结构（嵌套 children 只对 compound 布局有效），
    // 所以这里用「扁平节点 + 父→子边」，多根自然形成森林。
    const graph = {
      id: 'knowledge-tree-root',
      layoutOptions: {
        'elk.algorithm': 'mrtree',
        // 横向思维导图（m03463：用户给了一张「个人工作计划」的彩色导图，要求像那样串联）
        'elk.direction': 'RIGHT',
        // 同层兄弟是上下排开（间距 56），层与层之间是左右（间距 108）
        'elk.spacing.nodeNode': String(opts.horizontalGap ?? DEFAULT_H_GAP),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(opts.verticalGap ?? DEFAULT_V_GAP),
        'elk.mrtree.searchOrder': 'DFS',
      },
      children: tree.nodes.map((node) => ({ id: node.id, width: boxes.get(node.id)!.width, height: boxes.get(node.id)!.height })),
      // 同层子节点按 label 排序：mrtree 按边的先后决定兄弟顺序，不排会出现「看着没有先后」的随机排列
      edges: sortedTreeEdges(tree).map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
    };
    const result = await elk.layout(graph);
    const positions: Record<string, TreeNodeBox> = {};
    const walk = (node: ElkResult): void => {
      const box = boxes.get(node.id ?? '');
      if (node.id !== undefined && box !== undefined) {
        positions[node.id] = { x: node.x ?? 0, y: node.y ?? 0, width: box.width, height: box.height };
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(result as ElkResult);
    const width = Math.max(result.width ?? 0, ...Object.values(positions).map((box) => box.x + box.width));
    const height = Math.max(result.height ?? 0, ...Object.values(positions).map((box) => box.y + box.height));
    return { positions, engine: 'elk', width, height };
  } catch {
    return undefined;
  }
}

/**
 * 降级布局：经典 tidy tree —— 先算子树宽度（叶子 = 自身宽度，父 = 子宽之和 + 间距），
 * 再按「子节点依次排开、父节点居中于子节点区间」放坐标。多根按根顺序并排。
 */
export function fallbackTreeLayout(tree: KnowledgeTree, opts: TreeLayoutOptions = {}): TreeLayout {
  const hGap = opts.horizontalGap ?? DEFAULT_H_GAP;
  const vGap = opts.verticalGap ?? DEFAULT_V_GAP;
  const boxes = new Map<string, TreeNodeBox>();
  for (const node of tree.nodes) boxes.set(node.id, measureTreeNode(node, opts));
  const childrenOf = new Map<string, KnowledgeTreeNode[]>();
  for (const node of tree.nodes) {
    if (node.parentId === undefined) continue;
    const list = childrenOf.get(node.parentId) ?? [];
    list.push(node);
    childrenOf.set(node.parentId, list);
  }
  for (const [, list] of childrenOf) list.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const roots = tree.nodes.filter((node) => node.parentId === undefined);

  // 横向导图（m03463）：每层一列，列宽 = 该层最宽卡片 + 层间距；父子之间是左右关系。
  const colWidths: number[] = [];
  for (const node of tree.nodes) {
    const width = boxes.get(node.id)!.width;
    colWidths[node.depth] = Math.max(colWidths[node.depth] ?? 0, width);
  }
  const colX = (depth: number): number => {
    let x = 0;
    for (let level = 0; level < depth; level += 1) x += (colWidths[level] ?? 0) + vGap;
    return x;
  };

  const positions: Record<string, TreeNodeBox> = {};
  let cursorY = 0;
  const place = (node: KnowledgeTreeNode): void => {
    const box = boxes.get(node.id)!;
    const children = childrenOf.get(node.id) ?? [];
    if (children.length === 0) {
      // 叶子：依次往下排，彼此留 vGap
      positions[node.id] = { x: colX(node.depth), y: cursorY, width: box.width, height: box.height };
      cursorY += box.height + hGap;
      return;
    }
    const top = cursorY;
    for (const child of children) place(child);
    const bottom = cursorY - hGap;
    // 父节点垂直居中于子节点区间：连线短且不跨层，读起来就是「一条分支串下来」
    const center = (top + bottom) / 2;
    positions[node.id] = { x: colX(node.depth), y: Math.round(center - box.height / 2), width: box.width, height: box.height };
  };
  for (const root of roots) {
    place(root);
    cursorY += hGap * 2; // 多个根之间再空开一段，避免看成同一棵树
  }
  // 整图从 0 开始（place 时 y 从 0 起算，x 从 0 起算），无需平移
  const width = Math.max(0, ...Object.values(positions).map((box) => box.x + box.width));
  const height = Math.max(0, ...Object.values(positions).map((box) => box.y + box.height));
  return { positions, engine: 'fallback', width, height };
}

/** 知识树布局：先试 ELK，失败或不支持时降级（永远返回可用坐标，不抛）。 */
export async function layoutKnowledgeTree(tree: KnowledgeTree, opts: TreeLayoutOptions = {}): Promise<TreeLayout> {
  if (tree.nodes.length === 0) return { positions: {}, engine: 'fallback', width: 0, height: 0 };
  if (opts.forceFallback !== true) {
    const elk = await layoutWithElk(tree, opts);
    if (elk !== undefined) return elk;
  }
  return fallbackTreeLayout(tree, opts);
}

/* -------------------------------------------------------------------------- */
/* 由易到难排序（m06170）                                                       */
/* -------------------------------------------------------------------------- */

export interface DifficultyBand {
  level: QuizDifficulty;
  /** 这一带的顶边 y（同一带内所有节点 y 相同）。 */
  y: number;
  nodeIds: string[];
}

export interface DifficultyLayout extends TreeLayout {
  bands: DifficultyBand[];
  /** 画布高度里给 5 条带预留的总高度（空带也占位，图例才读得出一二三）。 */
  bandCount: number;
}

export interface DifficultyLayoutOptions {
  /** 同一条带里的横向间距 / 条带之间的纵向间距。 */
  gapX?: number;
  gapY?: number;
  padding?: number;
  /** 节点尺寸（界面传入与 DOM 同源的估算，避免两套账）。 */
  measure?: (node: KnowledgeTreeNode) => { width: number; height: number };
}

const DIFFICULTY_GAP_Y = 96;
const DIFFICULTY_GAP_X = 56;
const DIFFICULTY_PADDING = 28;

/**
 * 「由易到难」布局：按难度分 5 条横带（上 → 下 = 易 → 难），带内按树的先序顺序排，
 * 这样同一棵子树的知识点挨在一起、又整体服从难度阶梯。
 *
 * 与力导向布局的分工：力导向图看「关系」，这个布局看「顺序」。仍然画主干边，
 * 但父子可能跨带（父比子难），那是知识的真实情况，不作修正。
 */
export function layoutTreeByDifficulty(tree: KnowledgeTree, opts: DifficultyLayoutOptions = {}): DifficultyLayout {
  const gapX = Math.max(0, opts.gapX ?? DIFFICULTY_GAP_X);
  const gapY = Math.max(20, opts.gapY ?? DIFFICULTY_GAP_Y);
  const padding = Math.max(0, opts.padding ?? DIFFICULTY_PADDING);
  const measure = opts.measure ?? measureTreeNode;

  // 先序顺序：从根按「子 label 排序」遍历，保证带内顺序稳定可复现
  const labelOf = new Map(tree.nodes.map((node) => [node.id, node.label]));
  const childrenOf = new Map<string, string[]>();
  for (const edge of tree.edges) {
    const list = childrenOf.get(edge.source) ?? [];
    list.push(edge.target);
    childrenOf.set(edge.source, list);
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => (labelOf.get(a) ?? '').localeCompare(labelOf.get(b) ?? '', 'zh-Hans-CN'));
  }
  const order = new Map<string, number>();
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    order.set(id, order.size);
    for (const child of childrenOf.get(id) ?? []) walk(child);
  };
  for (const root of tree.roots) walk(root);
  for (const node of tree.nodes) walk(node.id); // 兜底：环/缺失根的节点也不丢

  const bandOf = new Map<QuizDifficulty, KnowledgeTreeNode[]>();
  for (const level of DIFFICULTY_LEVELS) bandOf.set(level, []);
  for (const node of tree.nodes) {
    const level = (node.difficulty ?? 1) as QuizDifficulty;
    (bandOf.get(level) ?? bandOf.get(1)!).push(node);
  }

  const positions: Record<string, TreeNodeBox> = {};
  const bands: DifficultyBand[] = [];
  let maxX = 0;
  DIFFICULTY_LEVELS.forEach((level, bandIndex) => {
    const y = padding + bandIndex * gapY;
    const nodes = [...(bandOf.get(level) ?? [])].sort((a, b) => {
      const diff = (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
      if (diff !== 0) return diff;
      return a.label.localeCompare(b.label, 'zh-Hans-CN');
    });
    let x = padding;
    let rowHeight = 0;
    for (const node of nodes) {
      const box = measure(node);
      positions[node.id] = { x, y, width: box.width, height: box.height };
      rowHeight = Math.max(rowHeight, box.height);
      x += box.width + gapX;
      maxX = Math.max(maxX, x - gapX);
    }
    bands.push({ level, y, nodeIds: nodes.map((node) => node.id) });
  });

  const bandCount = DIFFICULTY_LEVELS.length;
  return {
    positions,
    engine: 'fallback',
    width: Math.round(maxX + padding),
    height: Math.round(padding * 2 + (bandCount - 1) * gapY + 28),
    bands,
    bandCount,
  };
}
