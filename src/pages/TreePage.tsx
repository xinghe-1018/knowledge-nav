import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ReactFlow, Background, Controls, Handle, Position,
  type Node, type Edge, type NodeProps, type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import Fuse from 'fuse.js';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/Field';
import { MASTERY_LABEL } from '@/components/ui/MasteryDot';
import { DifficultyMeter } from '@/components/ui/DifficultyMeter';
import { EmptyState } from '@/components/ui/StateViews';
import { Button } from '@/components/ui/Button';
import { useCognitionStore } from '@/stores/cognitionStore';
import { buildKnowledgeTree, TIER_ORDER, tierOfNode, type KnowledgeTier, type KnowledgeTree, type KnowledgeTreeFilter } from '@/services/knowledgeTree';
import { forceLayoutGraph, type ForceLink, type ForceNode } from '@/services/forceLayout';
import { layoutTreeByDifficulty } from '@/services/treeLayout';
import { DIFFICULTY_LEVELS, DIFFICULTY_META, type DifficultySource } from '@/services/difficulty';
import { openCandidatePage } from '@/services/candidateSelection';
import { findLastLearningPoint } from '@/services/lastLearningPoint';
import type { Mastery, NodeKind, QuizDifficulty } from '@/types';

/**
 * 五个层级的颜色与标签（m03329：用户要「分类分开 + 每个分类有自己的颜色」）。
 * 颜色同时用于：卡片左侧色条、层级胶囊、主干边（父→子按子层级着色）、图例与缩略图。
 */
const TIER_META: Record<KnowledgeTier, { label: string; color: string; soft: string; hint: string }> = {
  'major-direction': { label: '大方向', color: '#2563eb', soft: '#2563eb1f', hint: '入口选的大方向，例如「计算机」' },
  'minor-direction': { label: '小方向', color: '#0e7490', soft: '#0e74901f', hint: '大方向下面的子领域，例如「人工智能」' },
  'major-concept': { label: '大知识点', color: '#7c3aed', soft: '#7c3aed1f', hint: '方向下的第一层概念，范围大、还能往下钻' },
  'minor-concept': { label: '小知识点', color: '#b45309', soft: '#b453091f', hint: '再往里钻的具体知识点' },
  keyword: { label: '关键词', color: '#57534e', soft: '#57534e1f', hint: '术语与末梢关键词，基本就是叶子' },
};
/** 颜色只表示「这是什么层级的知识点」（m03677 用户改令：颜色代表类型，不随看没看过变化）。 */
const tierColor = (tier: KnowledgeTier): string => TIER_META[tier].color;

const FILTERS: Array<{ id: KnowledgeTreeFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'learned', label: '已学' },
  { id: 'weak', label: '薄弱' },
];


type ConceptData = {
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
  /** 跨学科重叠（m04332）：这个知识点同时属于的另一门学科名；非空时节点上挂提示胶囊。 */
  overlap?: string[];
  /** 跨学科提示胶囊上的短文案（「跨学科」或「也属数学」）。 */
  overlapBadge?: string;
  hit?: boolean;
  dim?: boolean;
  /** 鼠标正停在它上面：给一圈强调环。难度排序下幽灵点不上图、可能一条边都没有，
   * 只靠「别人淡出」会看不出反馈（m10313），所以被悬停的点自己也要亮一下。 */
  hovered?: boolean;
  quizGap?: number;
  /** 点了「回到上次学习点」之后的高亮脉冲（m07036）：只是临时视觉，不落库。 */
  flash?: boolean;
};

/** 掌握度描边色（只在节点圆点外面套一圈细环，不抢「颜色 = 层级」的主语义）。 */
const MASTERY_RING: Record<Mastery, string> = {
  unknown: 'transparent',
  blurry: 'var(--color-mastery-blurry)',
  understood: 'var(--color-mastery-understood)',
  applied: 'var(--color-mastery-applied)',
  confused: 'var(--color-mastery-confused)',
};
/** 图例里按「从轻到重」排的四档掌握度（unknown = 没有环，不列）。 */
const MASTERY_ORDER: Mastery[] = ['blurry', 'understood', 'applied', 'confused'];

/** 量标签宽度：中文按字号宽度算，拉丁字符按 0.56 倍估（宁可算宽一点，也不让标签被截断）。 */
function estimateTextWidth(label: string, fontSize: number): number {
  let width = 0;
  for (const char of label) width += /[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(char) ? fontSize : fontSize * 0.56;
  return Math.ceil(width);
}

/**
 * 「看过」的状态图标宽度（m05288：不再写「未看」，改用视觉表达）。
 * m05540 用户：「没打开过的就已经是空心圆了，就不需要没看过的图标了」——
 * 所以没看过的点只靠空心虚线圆表达，不占图标位；看过的点才在后面挂一个小眼睛。
 */
const STATE_ICON_WIDTH = 15;
/** 难度刻度（5 根竖条）的占位宽度 + 与标签的间距（必须与 DifficultyMeter xs 尺寸同源）。 */
const DIFFICULTY_METER_WIDTH = 21;

function conceptBoxOf(data: ConceptData): { width: number; height: number } {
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

/**
 * 关系图谱里的概念节点（m03939 用户：「做成类似 Obsidian 的关系图谱的样式」）。
 * 一个圆点 + 一行标签，不画卡片边框：颜色 = 层级类型；实心 = 打开过、空心虚线 = 未读；
 * 外面那圈细环 = 掌握度；圆点大小 = 范围（往下还有多少概念）。
 */
function ConceptNode({ data }: NodeProps<Node<ConceptData>>) {
  const tier = TIER_META[data.tier];
  const color = tierColor(data.tier);
  const isRoot = data.depth === 0;
  const isBranch = data.depth === 1;
  const fontSize = isRoot ? 14 : isBranch ? 13 : 12.5;
  const dot = 10 + (isRoot ? 4 : isBranch ? 2 : 0) + Math.min(6, Math.round(Math.sqrt(data.scope) * 2));
  const ring = MASTERY_RING[data.mastery];
  const difficultyMeta = DIFFICULTY_META[data.difficulty];
  const title = [
    tier.label + '：' + tier.hint,
    '难度：' + difficultyMeta.label + '（' + data.difficulty + '/5）· ' + difficultyMeta.hint
      + (data.difficultySource === 'structure' ? '（按层级估算，还没拿到模型判断）' : ''),
    data.seen ? '已打开过' : '还没打开过（空心虚线）',
    '掌握度：' + MASTERY_LABEL[data.mastery],
    data.path !== undefined ? '路径：' + data.path : '',
    data.scope > 0 ? '「' + data.label + '」往下还有 ' + data.scope + ' 个概念' : '',
    data.overlap !== undefined && data.overlap.length > 0 ? '跨学科：也属于 ' + data.overlap.join('、') : '',
  ].filter((part) => part !== '').join('\n');
  return (
    <div
      className={[
        'group flex h-full w-full cursor-pointer items-center gap-1.5 rounded-full px-1.5 transition-all duration-150 hover:bg-sunken/70',
        data.hit ? 'bg-accent-soft ring-1 ring-accent/40' : '',
        data.flash === true ? 'kn-tree-flash' : '',
        data.hovered === true ? 'kn-tree-hover' : '',
        data.dim ? 'opacity-30' : '',
      ].join(' ')}
      data-tier={data.tier}
      data-seen={data.seen ? 'true' : 'false'}
      data-flash={data.flash === true ? 'true' : undefined}
      aria-label={data.scope > 0 ? '往下还有 ' + data.scope + ' 个概念' : undefined}
      title={title}
    >
      {/* 关系图谱不画卡框，边的锚点用两个透明的 Handle，精确落在圆点中心（左进右出）。
          位置 = 节点 px-1.5(6px) + 圆点外层宽度 (dot+7)/2 —— 之前写 dot/2+3 少了 6.5px，
          线头会停在圆点左边，看起来「没连到点上」（用户 m05589）。 */}
      <Handle type="target" position={Position.Left} className="!border-0 !bg-transparent" style={{ left: dot / 2 + 9.5, top: '50%', width: 1, height: 1, minWidth: 0, minHeight: 0, pointerEvents: 'none', transform: 'translate(-50%, -50%)' }} />
      <span aria-hidden="true" className="relative inline-flex shrink-0 items-center justify-center" style={{ width: dot + 7, height: dot + 7 }}>
        {ring !== 'transparent' ? <span className="absolute inset-0 rounded-full" style={{ border: '1.5px solid ' + ring, opacity: 0.75 }} /> : null}
        <span
          data-dot="true"
          className={['rounded-full', data.seen ? '' : 'border border-dashed'].join(' ')}
          style={{ width: dot, height: dot, background: data.seen ? color : 'var(--color-surface)', borderColor: color }}
        />
      </span>
      {/* 标签底衬（用户 m05705「线穿过标签文字」→ m05970「这个线怎么是断的，背景问题吧」）：
          不要垫不透明色块——色块会盖住画布点阵、并在文字两侧切出一段空白把线截断。
          改成 canvas 色的文字描边光晕（.kn-tree-label 里的 text-shadow）：线只在笔画
          周围 1–2px 被柔化，其余照常连过去，看上去就是「从字后面穿过去」。 */}
      <span
        className="kn-tree-label min-w-0 max-w-full truncate"
        style={{ fontSize, fontWeight: isRoot ? 650 : isBranch ? 600 : 500, color: 'var(--color-ink)' }}
      >
        {data.label}
      </span>
      <span
        className="kn-tree-diff shrink-0"
        data-difficulty={data.difficulty}
        data-difficulty-source={data.difficultySource}
        title={'难度：' + difficultyMeta.label + '（' + data.difficulty + '/5）· ' + difficultyMeta.hint}
      >
        <DifficultyMeter level={data.difficulty} size="xs" />
      </span>
      {data.seen ? (
        <span className="shrink-0 text-muted" style={{ opacity: 0.7 }} data-seen-icon="seen" title="看过：点开过这个知识点" aria-label="看过">
          <Icon name="eye" size={11} />
        </span>
      ) : null}
      {data.overlapBadge !== undefined ? (
        <span
          className="shrink-0 whitespace-nowrap rounded-full bg-accent-soft px-1 text-[10px] font-bold text-accent"
          title={'跨学科重叠：这个知识点同时属于 ' + (data.overlap ?? []).join('、') + '，两边共用同一条学习记录。'}
        >
          {data.overlapBadge}
        </span>
      ) : null}
      {data.quizGap !== undefined && data.quizGap > 0 ? (
        <span className="shrink-0 rounded-full bg-warning-soft px-1 text-[10px] font-bold text-warning" title={'自测有 ' + data.quizGap + ' 个错点'}>错{data.quizGap}</span>
      ) : null}
      <Handle type="source" position={Position.Right} className="!border-0 !bg-transparent" style={{ right: 'auto', left: dot / 2 + 9.5, top: '50%', width: 1, height: 1, minWidth: 0, minHeight: 0, pointerEvents: 'none', transform: 'translate(-50%, -50%)' }} />
    </div>
  );
}

type PendingData = {
  label: string;
  relation: string;
  batchId: string;
  key: string;
  /** 来源节点 id：悬停时用它把幽灵点和出处连起来（m05256）。 */
  sourceId?: string;
  /** 悬停别的点时，不相关的点淡出。 */
  dim?: boolean;
  /** 鼠标正停在它上面（与 ConceptData.hovered 同义）。 */
  hovered?: boolean;
  /** 未看的候选也按「它将来会落在哪一层」上色，颜色语义与真节点一致（m03677）。 */
  tier: KnowledgeTier;
  /** 候选的难度：模型给的或按层级估算的（m06477 起幽灵点也一定带刻度）。 */
  difficulty: QuizDifficulty;
  /** 模型判断 / 按层级估算——标题里如实说明。 */
  difficultySource: DifficultySource;
};

/** 「未看的延伸」（m03556）：LLM 给过、但用户还没点开的候选——图谱里是一颗灰色幽灵点（m03939）。 */
function PendingNode({ data }: NodeProps<Node<PendingData>>) {
  const tier = TIER_META[data.tier];
  return (
    <div
      className={[
        'flex h-full w-full cursor-pointer items-center gap-1.5 rounded-full px-1 transition-all duration-150 hover:bg-sunken/60',
        data.hovered === true ? 'kn-tree-hover' : '',
        data.dim ? 'opacity-25' : '',
      ].join(' ')}
      data-dim={data.dim === true ? 'true' : undefined}
      title={
        '延伸出去、还没打开过的知识点：' + data.label + '（' + data.relation + '）· 难度 ' + data.difficulty + '/5（' + DIFFICULTY_META[data.difficulty].label + '，' + (data.difficultySource === 'structure' ? '按层级估算' : '模型判断') + '）· 点击开始学'
      }
      data-difficulty-source={data.difficultySource}
      data-pending="true"
      data-tier={data.tier}
    >
      <Handle type="target" position={Position.Left} className="!border-0 !bg-transparent" style={{ left: 10, top: '50%', width: 1, height: 1, minWidth: 0, minHeight: 0, pointerEvents: 'none', transform: 'translate(-50%, -50%)' }} />
      <span aria-hidden="true" className="inline-block shrink-0 rounded-full border-2 border-dashed" style={{ width: 12, height: 12, borderColor: tier.color + '80' }} />
      <span className="kn-tree-label min-w-0 max-w-full truncate text-[12px]" style={{ color: 'var(--color-muted)' }}>{data.label}</span>
      <span className="kn-tree-diff kn-tree-diff-dim shrink-0" data-difficulty={data.difficulty} data-difficulty-source={data.difficultySource}>
        <DifficultyMeter level={data.difficulty} size="xs" />
      </span>
    </div>
  );
}

/** 「由易到难」视图的难度横带标尺（m06170）：让「上易下难」不用靠猜。 */
type BandData = { level: QuizDifficulty; count: number; dim?: boolean };

function BandLabel({ data }: NodeProps<Node<BandData>>) {
  const meta = DIFFICULTY_META[data.level];
  return (
    <div
      className="flex h-full w-full items-center gap-1.5 transition-opacity duration-150"
      // 标尺也要跟着悬停淡出：displayNodes 给所有非 concept 节点都写了 dim，
      // 早先这里只读 count，于是「由易到难」下悬停时 5 条标尺纹丝不动，看着就像高亮坏了。
      style={{ opacity: data.dim === true ? 0.25 : data.count === 0 ? 0.45 : 1 }}
      data-band={data.level}
      title={'难度 ' + data.level + '/5 · ' + meta.label + '：' + meta.hint}
    >
      <DifficultyMeter level={data.level} size="xs" color={meta.color} />
      <span className="text-[11px] font-semibold tracking-wide" style={{ color: meta.color }}>{meta.label}</span>
    </div>
  );
}

const nodeTypes = { concept: ConceptNode, pending: PendingNode, band: BandLabel };

interface LayoutState {
  /** concept 节点带 ConceptData，pending 是「未看」幽灵点（m03556）。 */
  nodes: Node[];
  edges: Edge[];
  /**
   * 过滤前的完整边表（三类都在）。悬停邻域必须用它算，不能用 edges：
   * 「由易到难」视图会把 pending 边整批丢掉（幽灵点不渲染），一个只有候选子节点的根节点
   * 在 edges 里就是孤点 → 悬停它时邻域只有自己、边一条也没有，画面毫无反馈
   * （用户 m10313「某个条件下鼠标放在节点上不会高亮相关节点」，实测该模式 hover 前后 DOM 完全一致）。
   */
  allEdges: Edge[];
  engine: 'force' | 'difficulty';
  width: number;
  height: number;
}

function buildFlow(tree: KnowledgeTree, subjectId?: string, sortMode: 'hierarchy' | 'difficulty' = 'hierarchy'): Promise<LayoutState> {
  return Promise.resolve().then(() => {
    const conceptData = new Map<string, ConceptData>();
    const flowNodes: Node[] = [];
    const forceNodes: ForceNode[] = [];
    const forceLinks: ForceLink[] = [];
    const edges: Edge[] = [];
    const tierById = new Map(tree.nodes.map((node) => [node.id, node.tier]));
    const colorOf = (id: string): string => {
      const tier = tierById.get(id);
      return tier === undefined ? 'var(--color-muted)' : tierColor(tier);
    };
    const isSeen = (id: string): boolean => {
      const state = tree.nodes.find((node) => node.id === id);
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
        ...(overlap.length > 0 ? { overlap, overlapBadge } : {}),
      };
      conceptData.set(node.id, data);
      const box = conceptBoxOf(data);
      flowNodes.push({
        id: node.id,
        type: 'concept',
        position: { x: 0, y: 0 },
        style: { width: box.width, height: box.height },
        data,
      } as Node);
      forceNodes.push({ id: node.id, width: box.width, height: box.height, level: node.depth });
    }

    // 边分三类（用户 m05256：「线又乱又连不对」——上一版把所有关系同时画在图上）：
    // ① 主干 parent：父 → 子，永远画。这是唯一的层级事实，也是画面里唯一常驻的线。
    // ② 关联 related：多父路径等交叉引用，默认不画；鼠标停在一个点上才画出它的关联线。
    // ③ 未看 pending：连到幽灵点，同样悬停才画。
    // 跨层串联 tierLinks 不再画：它连的是「祖先 → 深处后代」，视觉上等于重复一条捷径，
    // 会被读成直接父子（截图里「缩小定律 — 人工智能」那根长线就是它）。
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
      const parentDepth = tree.nodes.find((node) => node.id === pending.parentId)?.depth ?? 0;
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
      } as Node);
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
      const bandNodes: Node[] = difficultyLayout.bands.map((band) => ({
        id: 'band-' + band.level,
        type: 'band',
        position: { x: 2, y: band.y + 14 },
        style: { width: 68, height: 18 },
        draggable: false,
        selectable: false,
        connectable: false,
        data: { level: band.level, count: band.nodeIds.length },
      }) as Node);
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
  });
}

/**
 * 知识树（§9.5，M3 接线）：buildKnowledgeTree（主父树 + 交叉引用 + 成环切断 + filter）
 * + layoutKnowledgeTree（elkjs mrtree，失败降级纯 TS tidy）+ React Flow 渲染。
 * 只读 cognitionStore；点任意节点压栈进入内容页（H14，不清栈）。
 */
export function TreePage() {
  const navigate = useNavigate();
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);

  const [filter, setFilter] = useState<KnowledgeTreeFilter>('all');
  /** 排序方式（m06170）：层级先后（关系图谱） / 由易到难（难度分带）。 */
  const [sortMode, setSortMode] = useState<'hierarchy' | 'difficulty'>('hierarchy');
  /** 当前学科（大方向根 id，undefined = 全部学科放一起看；m04332）。 */
  const [subjectId, setSubjectId] = useState<string | undefined>(undefined);
  const [layout, setLayout] = useState<LayoutState | null>(null);
  const [layouting, setLayouting] = useState(false);
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<Set<KnowledgeTier>>(new Set());
  const rf = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  /** 当前缩放比例（标签按需显示：缩小时只留点，放大/悬停才看名字，用户 m05020）。 */
  const [zoom, setZoom] = useState(1);
  /** 悬停的节点 id（m05256：关系线不再常驻，停在点上才画出它的关联/未看线）。 */
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** 关系线是否全部常驻显示（默认关；给想一次看全的人一个开关）。 */
  const [showAllLinks, setShowAllLinks] = useState(false);
  const mergeNodesInto = useCognitionStore((s) => s.mergeNodesInto);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [mergeConfirm, setMergeConfirm] = useState<{ target: string; duplicate: string } | null>(null);
  const [mergeMsg, setMergeMsg] = useState<string | null>(null);
  /** 刚点了「回到上次学习点」的节点 id 与提示文案（m07036）：只做一过性高亮，不写任何学习状态。 */
  const [flashId, setFlashId] = useState<string | null>(null);
  const [focusMsg, setFocusMsg] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);

  const exitMerge = () => { setMergeMode(false); setMergeSource(null); setMergeConfirm(null); };
  const handleMergeClick = (id: string) => {
    if (mergeSource === null) { setMergeSource(id); return; }
    if (id === mergeSource) { setMergeSource(null); return; }
    setMergeConfirm({ target: id, duplicate: mergeSource });
  };
  const doMerge = () => {
    if (mergeConfirm === null) return;
    const dupLabel = nodes[mergeConfirm.duplicate]?.label ?? mergeConfirm.duplicate;
    const tgtLabel = nodes[mergeConfirm.target]?.label ?? mergeConfirm.target;
    try {
      const r = mergeNodesInto(mergeConfirm.target, mergeConfirm.duplicate);
      setMergeMsg('已把「' + dupLabel + '」合并进「' + tgtLabel + '」：重映射 ' + r.movedEdges + ' 条边、合并 ' + r.mergedEvidence + ' 条证据、' + r.remappedBatches + ' 个候选批。');
    } catch (caught) { setMergeMsg(caught instanceof Error ? caught.message : String(caught)); }
    exitMerge();
  };

  const tree = useMemo(() => buildKnowledgeTree({ nodes, edges, states, filter, ...(subjectId === undefined ? {} : { subjectId }) }), [nodes, edges, states, filter, subjectId]);

  /** 上次学习点（m07036）：最近一次打开过的节点，口径与入口页「继续上次学习」共用。 */
  const lastPoint = useMemo(() => findLastLearningPoint(nodes, states), [nodes, states]);

  useEffect(() => {
    if (tree.nodes.length === 0) { setLayout(null); return undefined; }
    let cancelled = false;
    setLayouting(true);
    void buildFlow(tree, subjectId, sortMode).then((result) => {
      if (cancelled) return;
      setLayout(result);
      setLayouting(false);
    });
    return () => { cancelled = true; };
  }, [tree, subjectId, sortMode]);

  const fuse = useMemo(() => new Fuse(tree.nodes, { keys: ['label'], threshold: 0.4 }), [tree.nodes]);
  const hitIds = useMemo(() => {
    const query = search.trim();
    if (query.length === 0) return null;
    return new Set(fuse.search(query).map((r) => r.item.id));
  }, [fuse, search]);

  /** 悬停时「和这个点直接相连」的节点 id 集合；其余节点淡出，只留下这一小簇关系。 */
  const hoverNeighbours = useMemo(() => {
    // 「全部显示」只决定哪些线常驻，不该把悬停反馈一起关掉：早先这里 return null，
    // 于是开着全部显示时鼠标放上去什么都不发生（用户 m10313）。现在两种模式都算邻域。
    if (hoverId === null || layout === null) return null;
    const rendered = new Set(layout.nodes.map((node) => node.id));
    const set = new Set<string>([hoverId]);
    for (const edge of layout.allEdges) {
      if (edge.source === hoverId && rendered.has(edge.target)) set.add(edge.target);
      if (edge.target === hoverId && rendered.has(edge.source)) set.add(edge.source);
    }
    return set;
  }, [hoverId, layout]);

  const displayNodes = useMemo<Node[]>(() => {
    if (layout === null) return [];
    return layout.nodes.map((node) => {
      const dimmedByHover = hoverNeighbours !== null && !hoverNeighbours.has(node.id);
      if (node.type !== 'concept') {
        // 「未看」虚线节点不参与掌握度/层级筛选，但同样跟随悬停淡出
        return { ...node, data: { ...(node.data as PendingData), dim: dimmedByHover, hovered: node.id === hoverId } };
      }
      const data = node.data as ConceptData;
      const hidden = tierFilter.size > 0 && !tierFilter.has(data.tier);
      const hit = (hitIds !== null && hitIds.has(node.id)) || (mergeMode && node.id === mergeSource);
      return {
        ...node,
        hidden,
        data: {
          ...data,
          hit,
          flash: flashId === node.id,
          hovered: node.id === hoverId,
          dim: dimmedByHover || (hitIds !== null && !hit),
        },
      };
    });
  }, [layout, tierFilter, hitIds, mergeMode, mergeSource, hoverNeighbours, flashId]);

  /**
   * 参与「居中取景」的节点盒：只看筛选（掌握度 / 层级），不看悬停与搜索高亮。
   * 教训（用户 m05523「为什么鼠标放上去会自动缩小」）：centerGraph 原来依赖 displayNodes，
   * 而 displayNodes 每次悬停都会被重算（加 dim 标记）→ centerGraph 换新函数 → 下面的 effect 重跑
   * → setCenter 把缩放退回「整图适配」的倍率，看起来就是鼠标一上去画面自动缩小。
   */
  const visibleBoxes = useMemo(() => {
    if (layout === null) return [];
    const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const node of layout.nodes) {
      if (node.type === 'concept') {
        const data = node.data as ConceptData;
        if (tierFilter.size > 0 && !tierFilter.has(data.tier)) continue;
      }
      const styleWidth = typeof node.style?.width === 'number' ? node.style.width : Number(node.style?.width);
      const styleHeight = typeof node.style?.height === 'number' ? node.style.height : Number(node.style?.height);
      boxes.push({
        x: node.position.x,
        y: node.position.y,
        w: Number.isFinite(styleWidth) ? styleWidth : 160,
        h: Number.isFinite(styleHeight) ? styleHeight : 46,
      });
    }
    return boxes;
  }, [layout, tierFilter]);

  // 进入本页 / 窗口尺寸变化 / 筛选变化后都重新把整张图摆到画布正中（用户 m04221「切换过来后让这个页面居中，让用户一眼看到」）。
  // 不用 React Flow 的 fitView：它按内部 measured 尺寸算，标签还没量完时会算偏（实测纵向溢出 1px、横向只占 69%）；
  // 这里用布局给出的真实卡片盒（与 DOM style 同源）算 bbox，再 setCenter，居中与留白都可控。
  const centerGraph = useCallback((duration = 0) => {
    const inst = rf.current;
    const el = canvasRef.current;
    if (inst === null || el === null || visibleBoxes.length === 0) return;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const box of visibleBoxes) {
      x0 = Math.min(x0, box.x);
      y0 = Math.min(y0, box.y);
      x1 = Math.max(x1, box.x + box.w);
      y1 = Math.max(y1, box.y + box.h);
    }
    const padding = 0.12;
    const zoom = Math.min(
      el.clientWidth / ((x1 - x0) * (1 + 2 * padding)),
      el.clientHeight / ((y1 - y0) * (1 + 2 * padding)),
      2.2,
    );
    inst.setCenter((x0 + x1) / 2, (y0 + y1) / 2, { zoom: Math.max(0.2, zoom), duration });
  }, [visibleBoxes]);

  /** 把画面移到一个布局节点上（m07036）：按布局真实盒算中心，放大到 1.35 倍。 */
  const centerOnNode = useCallback((nodeId: string, duration = 600): boolean => {
    const inst = rf.current;
    const node = layout?.nodes.find((item) => item.id === nodeId);
    if (inst === null || node === undefined) return false;
    const rawWidth = Number(node.style?.width);
    const rawHeight = Number(node.style?.height);
    const w = Number.isFinite(rawWidth) ? rawWidth : 160;
    const h = Number.isFinite(rawHeight) ? rawHeight : 46;
    inst.setCenter(node.position.x + w / 2, node.position.y + h / 2, { zoom: 1.35, duration });
    return true;
  }, [layout]);

  /**
   * 回到上次学习点（m07036）：先清掉会把它藏起来的筛选（搜索 / 层级 / 已学筛选 / 学科），
   * 再把画面移过去，并给节点一个短暂的脉冲；只动视图，不改任何学习记录（铁律 2 / H6）。
   */
  const goLastPoint = useCallback(() => {
    if (lastPoint === null) return;
    const nodeId = lastPoint.nodeId;
    setSearch('');
    setTierFilter(new Set());
    setFilter('all');
    setFlashId(nodeId);
    setFocusMsg('已回到上次学习点：' + lastPoint.label);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => { setFlashId(null); setFocusMsg(null); }, 2600);
    if (!centerOnNode(nodeId, 600)) {
      // 当前布局里没有它 = 被「学科分图」挡住了：退回全部学科，等布局重建后由下面的 effect 移过去。
      if (subjectId !== undefined) setSubjectId(undefined);
    }
  }, [lastPoint, centerOnNode, subjectId]);

  // 点了「回到上次学习点」之后，如果因为切换学科重建了布局，等新布局落地再移过去（m07036）。
  useEffect(() => {
    if (flashId === null || layout === null) return undefined;
    const timer = window.setTimeout(() => { centerOnNode(flashId, 500); }, 560);
    return () => window.clearTimeout(timer);
  }, [flashId, layout, centerOnNode]);

  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  useEffect(() => {
    if (layout === null) return undefined;
    // 两次：首帧先摆正，等标签字体量完再校一次
    const first = window.setTimeout(() => centerGraph(300), 60);
    const second = window.setTimeout(() => centerGraph(200), 420);
    return () => { window.clearTimeout(first); window.clearTimeout(second); };
  }, [layout, centerGraph]);

  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => centerGraph(200), 180);
    };
    window.addEventListener('resize', onResize);
    return () => { window.clearTimeout(timer); window.removeEventListener('resize', onResize); };
  }, [centerGraph]);

  const displayEdges = useMemo<Edge[]>(() => {
    if (layout === null) return [];
    const hiddenIds = new Set(displayNodes.filter((n) => n.hidden).map((n) => n.id));
    const out: Edge[] = [];
    for (const edge of layout.edges) {
      if (hiddenIds.has(edge.source) || hiddenIds.has(edge.target)) continue;
      const kind = (edge.data as { kind?: string } | undefined)?.kind ?? 'parent';
      const onHover = hoverId !== null && (edge.source === hoverId || edge.target === hoverId);
      // 常驻的只有主干：其它关系要么开了「全部显示」，要么正在悬停这个点。
      if (kind !== 'parent' && !showAllLinks && !onHover) continue;
      // 开着「全部显示」时也要加粗悬停这一簇：线都在，但得看得出鼠标停的是谁的关系。
      const emphasize = onHover;
      out.push({
        ...edge,
        hidden: false,
        ...(emphasize
          ? {
              style: {
                ...edge.style,
                opacity: kind === 'parent' ? 0.95 : 0.85,
                strokeWidth: kind === 'parent' ? 1.8 : 1.3,
              },
              zIndex: 2,
            }
          : {}),
      });
    }
    return out;
  }, [layout, displayNodes, hoverId, showAllLinks]);

  useEffect(() => {
    if (hitIds === null || layout === null || rf.current === null) return;
    const first = layout.nodes.find((n) => hitIds.has(n.id));
    if (first !== undefined) rf.current.setCenter(first.position.x + 75, first.position.y + 20, { zoom: 1.1, duration: 400 });
  }, [hitIds, layout]);

  const [pendingBusy, setPendingBusy] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);

  /** 点「未看」节点：走候选落点（可能复用已有概念）→ 真节点 → 进内容页。 */
  const openPending = async (data: PendingData) => {
    if (pendingBusy) return;
    setPendingBusy(true);
    setPendingError(null);
    try {
      const result = await openCandidatePage(data.batchId, data.key);
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setPendingError('打开「' + data.label + '」失败：' + (caught instanceof Error ? caught.message : String(caught)));
    } finally {
      setPendingBusy(false);
    }
  };

  /** 跨学科重叠的知识点（同时属于 ≥2 个学科）：图上给它们挂了「也属…」提示（m04332）。 */
  const overlapCount = useMemo(() => tree.nodes.filter((node) => node.subjectIds.length >= 2).length, [tree]);
  const currentSubject = subjectId === undefined ? undefined : tree.subjects.find((subject) => subject.id === subjectId);

  const tierCounts = useMemo(() => {
    const counts = new Map<KnowledgeTier, number>();
    for (const node of tree.nodes) counts.set(node.tier, (counts.get(node.tier) ?? 0) + 1);
    return counts;
  }, [tree]);

  const toggleTier = (tier: KnowledgeTier) => setTierFilter((prev) => {
    const next = new Set(prev);
    if (next.has(tier)) next.delete(tier); else next.add(tier);
    return next;
  });

  return (
    <div>
      <PageHeader
        eyebrow="谱系"
        title="知识树"
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="outline">{layout !== null ? '关系图谱' : layouting ? '布局计算中…' : '暂无图谱'}</Badge>
            {currentSubject !== undefined ? <Badge tone="outline" icon={<Icon name="book" size={12} />}>{currentSubject.label}</Badge> : null}
            <Badge tone="neutral">{tree.stats.total} 节点</Badge>
            {overlapCount > 0 ? (
              <Badge tone="outline" title="这些知识点同时挂在两门学科下（同一份学习记录），切到任一学科都能看到，并会互相提示。">跨学科重叠 {overlapCount}</Badge>
            ) : null}
          </div>
        }
      />

      {tree.nodes.length === 0 ? (
        <EmptyState
          icon="network"
          title="知识树还是空的"
          description="从入口选一个方向、完成一次小测量，或直接打开一个节点，树就会长出来。"
          action={<Button variant="primary" icon={<Icon name="compass" size={15} />} onClick={() => navigate('/entry')}>去入口开始</Button>}
        />
      ) : (
        <>
          {tree.subjects.length >= 2 ? (
            <Card flush className="mb-4 flex flex-wrap items-center gap-2 p-3">
              <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted">
                <Icon name="book" size={13} />学科分图
              </span>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按学科分图">
                <Chip selected={subjectId === undefined} onClick={() => setSubjectId(undefined)}>全部学科</Chip>
                {tree.subjects.map((subject) => (
                  <Chip key={subject.id} selected={subjectId === subject.id} onClick={() => setSubjectId(subject.id)}>
                    {subject.label}（{subject.nodeIds.length}）
                  </Chip>
                ))}
              </div>
            </Card>
          ) : null}
          <Card flush className="mb-4 flex flex-wrap items-center gap-3 p-3">
            <div className="relative min-w-52 flex-1">
              <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <TextInput className="h-9 pl-9" placeholder="搜索节点（fuse.js 模糊匹配）" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索节点" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="谱系过滤">
              {FILTERS.map((f) => (
                <Chip key={f.id} selected={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</Chip>
              ))}
            </div>
            <span className="h-5 w-px bg-line" />
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="关系线显示">
              <span className="text-muted" title="关系线显示方式" aria-hidden="true"><Icon name="link" size={13} /></span>
              <Chip selected={!showAllLinks} onClick={() => setShowAllLinks(false)}>悬停看</Chip>
              <Chip selected={showAllLinks} onClick={() => setShowAllLinks(true)}>全部显示</Chip>
            </div>
            <span className="h-5 w-px bg-line" />
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="排序方式">
              <span className="text-muted" title="怎么排这张图" aria-hidden="true"><Icon name="layers" size={13} /></span>
              <Chip selected={sortMode === 'hierarchy'} onClick={() => setSortMode('hierarchy')}>层级先后</Chip>
              <Chip selected={sortMode === 'difficulty'} onClick={() => setSortMode('difficulty')}>由易到难</Chip>
            </div>
            <span className="h-5 w-px bg-line" />
            <Button variant={mergeMode ? 'primary' : 'secondary'} size="sm" icon={<Icon name="link" size={14} />} onClick={() => { if (mergeMode) exitMerge(); else { setMergeMode(true); setMergeMsg(null); } }}>{mergeMode ? '退出合并' : '合并重复节点'}</Button>
          </Card>

          {/* 画布 + 右侧栏（用户 m05722：统计和图例都放到知识树页面右侧，删掉掌握度图例与所有解释小字） */}
          <div className={['flex flex-col gap-4 lg:flex-row lg:items-stretch', tree.subjects.length >= 2 ? 'lg:h-[clamp(480px,calc(100vh-430px),900px)]' : 'lg:h-[clamp(520px,calc(100vh-350px),940px)]'].join(' ')}>
            <div
              ref={canvasRef}
              data-labels={zoom >= 0.62 ? 'on' : 'off'}
              className="kn-tree-canvas relative h-[420px] min-w-0 overflow-hidden rounded-lg border border-line bg-surface sm:h-[520px] lg:h-full lg:flex-1"
            >
            {/* 回到上次学习点（m07036）：最近一次打开过的节点；点一下把画面移过去，只动视图不动记录。 */}
            {lastPoint !== null ? (
              <button
                type="button"
                onClick={goLastPoint}
                data-last-point={lastPoint.nodeId}
                title={'上次学到：' + lastPoint.label + '（点一下把画面移过去）'}
                className="absolute left-3 top-3 z-10 inline-flex max-w-[calc(100%-1.5rem)] items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-ink-soft shadow-card transition-colors hover:bg-sunken"
              >
                <Icon name="signpost" size={14} className="shrink-0 text-accent" />
                <span className="shrink-0">回到上次学习</span>
                <span className="min-w-0 truncate font-semibold text-ink">{lastPoint.label}</span>
              </button>
            ) : null}
            <span role="status" aria-live="polite" data-locate-status="true" className="sr-only">{focusMsg ?? ''}</span>
            <ReactFlow
              nodes={displayNodes}
              edges={displayEdges}
              nodeTypes={nodeTypes}
              onNodeClick={(_e, node) => {
                if (node.type === 'pending') { void openPending(node.data as PendingData); return; }
                if (node.type !== 'concept') return;
                if (mergeMode) { handleMergeClick(node.id); return; }
                navigate('/node/' + encodeURIComponent(node.id));
              }}
              onInit={(inst) => { rf.current = inst; }}
              onMove={(_event, viewport) => setZoom(viewport.zoom)}
              // 难度标尺（band）只是刻度不是知识点，悬停它不该把整张图淡出（m10313）
              onNodeMouseEnter={(_event, node) => { if (node.type !== 'band') setHoverId(node.id); }}
              onNodeMouseLeave={(_event, node) => setHoverId((prev) => (prev === node.id ? null : prev))}
              onPaneClick={() => setHoverId(null)}
              minZoom={0.2}
              maxZoom={2.6}
              nodesDraggable={false}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} size={1} color="var(--color-line-strong)" />
              <Controls showInteractive={false} />

            </ReactFlow>
              {/* 统计浮在画布右下角（用户 m05820：统计不放右侧栏，放到上面那块画布的右下角） */}
              <div className="pointer-events-none absolute bottom-3 right-3 z-10 max-w-[calc(100%-1.5rem)] rounded-lg border border-line bg-surface/95 px-3 py-2 shadow-card" data-stats-overlay="true">
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted"><Icon name="chart" size={12} />统计</p>
                <p className="mt-0.5 text-xs leading-5 text-ink-soft">共 {tree.stats.total} · 已学 {tree.stats.learned} · 薄弱 {tree.stats.weak} · 掌握 {tree.stats.mastered} · 未接触 {tree.stats.untouched}</p>
              </div>
          </div>

            <aside aria-label="图例" className="flex shrink-0 flex-col gap-3 lg:w-72 lg:overflow-y-auto xl:w-80">
              <Card flush className="p-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted"><Icon name="layers" size={13} />层级（颜色）</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-label="按层级过滤">
                  {TIER_ORDER.map((tier) => {
                    const meta = TIER_META[tier];
                    const count = tierCounts.get(tier) ?? 0;
                    return (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={tierFilter.has(tier)}
                        aria-label={`只看${meta.label}（${count} 个）`}
                        title={meta.hint}
                        onClick={() => toggleTier(tier)}
                        disabled={count === 0}
                        className={['flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-sm text-ink-soft transition-colors', tierFilter.has(tier) ? 'border-ink/20 bg-sunken font-medium' : 'border-transparent hover:bg-sunken/70', count === 0 ? 'cursor-not-allowed opacity-40' : ''].join(' ')}
                      >
                        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: meta.color }} />
                        {meta.label}
                        <span className="tabular-nums text-xs text-muted">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </Card>
              <Card flush className="p-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted"><Icon name="bookmark" size={13} />看没看过（填充）</p>
                <div className="flex flex-col gap-1.5 text-sm text-ink-soft">
                  {/* 用图里真实出现的三档层级色做样例（单一紫色会和实际节点色对不上，用户 m05858 要求「图例和图内颜色统一」） */}
                  <span className="flex items-center gap-2"><span className="flex items-center gap-1"><span key="TIER_META['major-direction'].color" aria-hidden="true" className="h-3 w-3 rounded-full" style={{ background: TIER_META['major-direction'].color }} /><span key="TIER_META['major-concept'].color" aria-hidden="true" className="h-3 w-3 rounded-full" style={{ background: TIER_META['major-concept'].color }} /><span key="TIER_META['minor-concept'].color" aria-hidden="true" className="h-3 w-3 rounded-full" style={{ background: TIER_META['minor-concept'].color }} /></span>打开过</span>
                  <span className="flex items-center gap-2"><span className="flex items-center gap-1"><span key="TIER_META['major-direction'].color" aria-hidden="true" className="h-3 w-3 rounded-full border border-dashed" style={{ borderColor: TIER_META['major-direction'].color }} /><span key="TIER_META['major-concept'].color" aria-hidden="true" className="h-3 w-3 rounded-full border border-dashed" style={{ borderColor: TIER_META['major-concept'].color }} /><span key="TIER_META['minor-concept'].color" aria-hidden="true" className="h-3 w-3 rounded-full border border-dashed" style={{ borderColor: TIER_META['minor-concept'].color }} /></span>没打开过</span>
                  <span className="flex items-center gap-2"><span className="flex items-center gap-1"><span key="TIER_META['major-direction'].color + '80'" aria-hidden="true" className="h-3 w-3 rounded-full border-2 border-dashed" style={{ borderColor: TIER_META['major-direction'].color + '80' }} /><span key="TIER_META['major-concept'].color + '80'" aria-hidden="true" className="h-3 w-3 rounded-full border-2 border-dashed" style={{ borderColor: TIER_META['major-concept'].color + '80' }} /><span key="TIER_META['minor-concept'].color + '80'" aria-hidden="true" className="h-3 w-3 rounded-full border-2 border-dashed" style={{ borderColor: TIER_META['minor-concept'].color + '80' }} /></span>模型的延伸</span>
                </div>
              </Card>
              <Card flush className="p-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted"><Icon name="chart" size={13} />难度（小格）</p>
                <div className="flex flex-col gap-1 text-sm text-ink-soft" role="group" aria-label="难度说明">
                  {DIFFICULTY_LEVELS.map((level) => (
                    <span key={level} className="flex items-center gap-2">
                      <DifficultyMeter level={level} size="xs" />
                      <span className="tabular-nums text-xs text-muted">{level}/5</span>
                      <span>{DIFFICULTY_META[level].label}</span>
                    </span>
                  ))}
                </div>
              </Card>
              <Card flush className="p-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted"><Icon name="gauge" size={13} />外环（掌握度）</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-ink-soft" role="group" aria-label="掌握度外环说明">
                  {MASTERY_ORDER.map((mastery) => (
                    <span key={mastery} className="flex items-center gap-1.5">
                      <span aria-hidden="true" className="h-3 w-3 rounded-full border-[1.5px]" style={{ borderColor: MASTERY_RING[mastery] }} />
                      {MASTERY_LABEL[mastery]}
                    </span>
                  ))}
                </div>
              </Card>
              <Card flush className="p-3">
                <p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-muted">关系</p>
                <div className="flex flex-col gap-1.5 text-sm text-ink-soft">
                  <span className="flex items-center gap-2">
                    <svg width="36" height="8" aria-hidden="true">
                      <line key="major-direction" x1={0.0} y1="4" x2={7.2} y2="4" stroke={TIER_META['major-direction'].color} strokeWidth="1.6" />
                      <line key="minor-direction" x1={7.2} y1="4" x2={14.4} y2="4" stroke={TIER_META['minor-direction'].color} strokeWidth="1.6" />
                      <line key="major-concept" x1={14.4} y1="4" x2={21.6} y2="4" stroke={TIER_META['major-concept'].color} strokeWidth="1.6" />
                      <line key="minor-concept" x1={21.6} y1="4" x2={28.8} y2="4" stroke={TIER_META['minor-concept'].color} strokeWidth="1.6" />
                      <line key="keyword" x1={28.8} y1="4" x2={36.0} y2="4" stroke={TIER_META['keyword'].color} strokeWidth="1.6" />
                    </svg>
                    主干线
                  </span>
                  <span className="flex items-center gap-2">
                    <svg width="26" height="8" aria-hidden="true"><line x1="0" y1="4" x2="26" y2="4" stroke="var(--color-muted)" strokeWidth="1" opacity="0.45" /></svg>
                    关联线
                  </span>
                  <span className="flex items-center gap-2">
                    <svg width="26" height="8" aria-hidden="true"><line x1="0" y1="4" x2="26" y2="4" stroke="var(--color-muted)" strokeWidth="1.2" strokeDasharray="3 4" /></svg>
                    未看的延伸
                  </span>
                </div>
              </Card>
            </aside>
          </div>
        </>
      )}

      {mergeMode ? (
        <div className="mt-3 rounded-md border border-accent-line bg-accent-soft px-3 py-2 text-sm text-ink-soft" role="status">
          合并模式：先点「要删除的重复节点」，再点「保留的目标节点」。{mergeSource !== null ? '已选重复节点：' + (nodes[mergeSource]?.label ?? mergeSource) + '，请点目标节点。' : '等待选择第一个节点。'}
        </div>
      ) : null}
      {pendingBusy ? (
        <div className="mt-3 rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-soft" role="status">正在打开这个延伸概念…</div>
      ) : null}
      {pendingError !== null ? (
        <div className="mt-3 rounded-md border border-warning bg-warning-soft px-3 py-2 text-sm text-warning" role="alert">{pendingError}</div>
      ) : null}
      {mergeMsg !== null ? (
        <div className="mt-3 rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-soft" role="status">{mergeMsg}</div>
      ) : null}
      {mergeConfirm !== null ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="合并节点确认">
          <div className="anim-fade absolute inset-0 bg-ink/25" onClick={() => setMergeConfirm(null)} />
          <Card className="anim-pop relative z-10 w-full max-w-sm shadow-pop">
            <h3 className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="link" size={17} />合并重复节点</h3>
            <p className="text-sm text-ink-soft">把「{nodes[mergeConfirm.duplicate]?.label ?? mergeConfirm.duplicate}」合并进「{nodes[mergeConfirm.target]?.label ?? mergeConfirm.target}」？</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setMergeConfirm(null)}>取消</Button>
              <Button variant="primary" size="sm" onClick={doMerge}>确认合并</Button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
