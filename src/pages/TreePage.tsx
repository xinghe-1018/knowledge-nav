import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ReactFlow, Background, Controls, Handle, Position,
  type Node, type Edge, type NodeProps, type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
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
import { Modal, useModalDismiss } from '@/components/ui/Modal';
import { useCognitionStore } from '@/stores/cognitionStore';
import { TIER_ORDER, type KnowledgeTree, type KnowledgeTreeFilter, type KnowledgeTier } from '@/services/knowledgeTree';
import {
  TIER_META, type BandData, type ConceptData, type LayoutState, type PendingData,
} from '@/services/treeFlow';
import { buildDisplayEdges, buildDisplayNodes } from '@/services/treeDisplay';
import { DIFFICULTY_LEVELS, DIFFICULTY_META } from '@/services/difficulty';
import { openCandidatePage } from '@/services/candidateSelection';
import { findLastLearningPoint } from '@/services/lastLearningPoint';
import {
  fallbackToInlineBackend, getRetrievalBackend, nextRequestId,
  type RetrievalResponse, type TreeLayoutInput, type TreeLayoutOptions,
} from '@/services/retrieval';
import { fingerprintTreeLayout, readLayoutCache, writeLayoutCache } from '@/services/retrieval/layoutCache';
import { applyTreeHoverHighlight } from '@/services/treeHoverHighlight';
import { ContextMenu } from '@/components/floating/ContextMenu';
import { FloatingDetailWindow, type FloatingDetailSpec } from '@/components/floating/FloatingDetailWindow';
import { capWindows } from '@/components/floating/geometry';
import { toggleNodeBookmark } from '@/services/bookmarks';
import { isBookmarked, useBookmarkStore } from '@/stores/bookmarkStore';
import { resolveOrCreateConceptNode } from '@/services/measurement';
import type { Mastery } from '@/types';

const FILTERS: Array<{ id: KnowledgeTreeFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'learned', label: '已学' },
  { id: 'weak', label: '薄弱' },
];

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

/** 超过这个节点数就只渲染视口内的节点（m11.3 D4：800 是实测「开始明显掉帧」的门槛）。 */
const VIRTUALIZE_THRESHOLD = 800;
/** 搜索输入 → 请求的防抖（M11.4：D5 预算「输入到结果 <100ms」，150ms 防抖 + 本地索引仍在预算内）。 */
const SEARCH_DEBOUNCE_MS = 150;

/** 空树时的统计口径，避免 tree 还没回来时页头/浮层读 undefined。 */
const EMPTY_STATS = { total: 0, learned: 0, weak: 0, mastered: 0, untouched: 0, pending: 0 };

/**
 * 关系图谱里的概念节点（m03939 用户：「做成类似 Obsidian 的关系图谱的样式」）。
 * 一个圆点 + 一行标签，不画卡片边框：颜色 = 层级类型；实心 = 打开过、空心虚线 = 未读；
 * 外面那圈细环 = 掌握度；圆点大小 = 范围（往下还有多少概念）。
 *
 * M11.3：React.memo + props 只有原始值（data 里全是 string/number/boolean/数组），
 * 悬停不再改 data（改由 src/services/treeHoverHighlight.ts 直接写 DOM），
 * 所以鼠标移动时这个组件 0 次 re-render。
 */
const ConceptNode = memo(function ConceptNode({ data }: NodeProps<Node<ConceptData>>) {
  const tier = TIER_META[data.tier];
  const color = tier.color;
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
    data.overlapSubjects !== undefined ? '跨学科：也属于 ' + data.overlapSubjects : '',
  ].filter((part) => part !== '').join('\n');
  return (
    <div
      className={[
        'group flex h-full w-full cursor-pointer items-center gap-1.5 rounded-full px-1.5 transition-[background-color,opacity] duration-[var(--motion-fast)] ease-out hover:bg-sunken/70',
        data.hit ? 'bg-accent-soft ring-1 ring-accent/40' : '',
        data.flash === true ? 'kn-tree-flash' : '',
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
          title={'跨学科重叠：这个知识点同时属于 ' + (data.overlapSubjects ?? '') + '，两边共用同一条学习记录。'}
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
});

/** 「未看的延伸」（m03556）：LLM 给过、但用户还没点开的候选——图谱里是一颗灰色幽灵点（m03939）。 */
const PendingNode = memo(function PendingNode({ data }: NodeProps<Node<PendingData>>) {
  const tier = TIER_META[data.tier];
  return (
    <div
      className="flex h-full w-full cursor-pointer items-center gap-1.5 rounded-full px-1 transition-[background-color,opacity] duration-[var(--motion-fast)] ease-out hover:bg-sunken/60"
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
});

/**
 * 「由易到难」视图的难度横带标尺（m06170）：让「上易下难」不用靠猜。
 * 悬停淡出改由 .kn-tree-canvas[data-hover-id] .react-flow__node-band 的 CSS 负责（M11.3），
 * 这里只保留「这一档空了就弱化」的静态样式。
 */
const BandLabel = memo(function BandLabel({ data }: NodeProps<Node<BandData>>) {
  const meta = DIFFICULTY_META[data.level];
  return (
    <div
      className="flex h-full w-full items-center gap-1.5 transition-opacity duration-[var(--motion-fast)] ease-out"
      style={{ opacity: data.count === 0 ? 0.45 : 1 }}
      data-band={data.level}
      title={'难度 ' + data.level + '/5 · ' + meta.label + '：' + meta.hint}
    >
      <DifficultyMeter level={data.level} size="xs" color={meta.color} />
      <span className="text-[11px] font-semibold tracking-wide" style={{ color: meta.color }}>{meta.label}</span>
    </div>
  );
});

const nodeTypes = { concept: ConceptNode, pending: PendingNode, band: BandLabel };

/**
 * 知识树（§9.5，M3 接线；M11.2 起建树与布局走检索后端/Worker）。
 *
 * 流程：store 快照 → 布局缓存命中就先画 → backend.request('tree-layout') → 回包替换。
 * 悬停只写 DOM（M11.3），搜索走 backend（M11.4），视图状态仍然只读 cognitionStore（铁律 2）。
 * 点任意节点压栈进入内容页（H14，不清栈）。
 */
export function TreePage() {
  const navigate = useNavigate();
  const nodes = useCognitionStore((s) => s.nodes);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const batches = useCognitionStore((s) => s.batches);

  const [filter, setFilter] = useState<KnowledgeTreeFilter>('all');
  /** 排序方式（m06170）：层级先后（关系图谱） / 由易到难（难度分带）。 */
  const [sortMode, setSortMode] = useState<'hierarchy' | 'difficulty'>('hierarchy');
  /** 当前学科（大方向根 id，undefined = 全部学科放一起看；m04332）。 */
  const [subjectId, setSubjectId] = useState<string | undefined>(undefined);
  /** 树模型与布局由后端回包写入（M11.2）；null = 还没拿到任何一版。 */
  const [tree, setTree] = useState<KnowledgeTree | null>(null);
  const [layout, setLayout] = useState<LayoutState | null>(null);
  const [layouting, setLayouting] = useState(true);
  /** 降级/失败的提示（worker 起不来时给一句「已切回兼容模式」，不弹窗、不打断）。 */
  const [layoutNotice, setLayoutNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  /** 搜索命中（M11.4 走 backend；null = 没在搜索）。 */
  const [hitIds, setHitIds] = useState<Set<string> | null>(null);
  const [tierFilter, setTierFilter] = useState<Set<KnowledgeTier>>(new Set());
  const rf = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  /** 当前缩放比例（标签按需显示：缩小时只留点，放大/悬停才看名字，用户 m05020）。 */
  const [zoom, setZoom] = useState(1);
  /** 悬停的节点 id（m05256：关系线不再常驻，停在点上才画出它的关联/未看线）。 */
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** hoverId 的无延迟镜像：鼠标节点间移动时 onNodeMouseLeave 可能晚于 onNodeMouseEnter 派发。 */
  const hoverRef = useRef<string | null>(null);
  /** 右键菜单（M8.1）：此刻点的是哪个节点、菜单位置。 */
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  /** 悬浮详细窗（M8.1）：最多 3 个，旧的自动关。不压视图栈、不导航。 */
  const [details, setDetails] = useState<Array<{ key: string; spec: FloatingDetailSpec }>>([]);
  /** 关系线是否全部常驻显示（默认关；给想一次看全的人一个开关）。 */
  const [showAllLinks, setShowAllLinks] = useState(false);
  const mergeNodesInto = useCognitionStore((s) => s.mergeNodesInto);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [mergeConfirm, setMergeConfirm] = useState<{ target: string; duplicate: string } | null>(null);
  const [mergeMsg, setMergeMsg] = useState<string | null>(null);
  /** 图谱节点是普通 div，点它不会成为 activeElement；取消确认后回到进入合并模式的按钮。 */
  const mergeTriggerRef = useRef<HTMLButtonElement | null>(null);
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
  /** 开一个悬浮详细窗（M8.1）：同一个目标只保留一个窗，最多 3 个（旧的自动关）。 */
  const openDetail = useCallback((spec: FloatingDetailSpec) => {
    const key = spec.kind === 'term' ? 'term:' + spec.termKey : 'node:' + spec.nodeId;
    setDetails((list) => capWindows([...list.filter((item) => item.key !== key), { key, spec }]));
  }, []);

  const closeDetail = useCallback((key: string) => {
    setDetails((list) => list.filter((item) => item.key !== key));
  }, []);

  /** 树节点右键 → 菜单（M8.1）；band 标尺与 pending 不给菜单。 */
  const onNodeContextMenu = useCallback((event: ReactMouseEvent, node: Node) => {
    if (node.type !== 'concept') return;
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, nodeId: node.id });
  }, []);

  /** 右键菜单里「悬浮详细」：建窗，不导航、不压栈。 */
  const openNodeDetail = useCallback((nodeId: string) => {
    const node = nodes[nodeId];
    if (node === undefined) return;
    openDetail({ kind: 'concept', nodeId, label: node.label });
  }, [nodes, openDetail]);

  /** 窗内点关键词胶囊：先解析/建点，再开新窗（不导航）。 */
  const openConceptWindow = useCallback((canonicalKey: string, label: string) => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey, label });
    openDetail({ kind: 'concept', nodeId, label });
  }, [openDetail]);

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

  /**
   * 建树 + 布局（M11.2）：先读上次布局缓存立刻出图，再向 backend 要新的一版替换。
   * 失败一次（worker 挂了/起不来）就切 Inline 重试一次，仍然失败才把错误写在页面顶部。
   */
  useEffect(() => {
    const input: TreeLayoutInput = {
      nodes,
      edges,
      states,
      batches,
      filter,
      ...(subjectId === undefined ? {} : { subjectId }),
    };
    const layoutOptions: TreeLayoutOptions = { sortMode };
    const fingerprint = fingerprintTreeLayout(input, layoutOptions);
    const cached = readLayoutCache(fingerprint);
    if (cached !== null) {
      setTree(cached.tree);
      setLayout(cached.layout);
      setLayouting(false);
    } else {
      setLayouting(true);
    }
    const controller = new AbortController();
    let disposed = false;
    const run = async (): Promise<void> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const backend = getRetrievalBackend();
        const requestId = nextRequestId('tree');
        try {
          const response: RetrievalResponse = await backend.request(
            { kind: 'tree-layout', requestId, input, layout: layoutOptions },
            { signal: controller.signal },
          );
          if (disposed || controller.signal.aborted) return;
          if (!response.ok || response.kind !== 'tree-layout') {
            setLayouting(false);
            setLayoutNotice('布局没算出来：' + (response.ok ? '回包类型不对' : response.error));
            return;
          }
          setTree(response.tree);
          setLayout(response.layout);
          setLayouting(false);
          setLayoutNotice(null);
          writeLayoutCache(fingerprint, { tree: response.tree, layout: response.layout });
          return;
        } catch (caught) {
          if (disposed || controller.signal.aborted) return;
          const message = caught instanceof Error ? caught.message : String(caught);
          if (attempt === 0 && backend.kind === 'worker') {
            // 兼容模式：结果完全一致，只是占主线程；提示一次就够，不弹窗。
            fallbackToInlineBackend(message);
            setLayoutNotice('布局线程没能接上，已切回兼容模式（结果一致，可能略慢）。');
            continue;
          }
          setLayouting(false);
          setLayoutNotice('布局没算出来：' + message);
          return;
        }
      }
    };
    void run();
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [nodes, edges, states, batches, filter, subjectId, sortMode]);

  /** 搜索只搬 label（M11.4）：树变了才重算这份列表。 */
  const searchLabels = useMemo(
    () => (tree === null ? [] : tree.nodes.map((node) => ({ id: node.id, label: node.label }))),
    [tree],
  );

  /**
   * 搜索（M11.4）：150ms 防抖 + backend 请求；新结果没回来之前保留上一次命中集合，
   * 这样输入过程中画面不会「一闪一闪清空再亮起」。
   */
  useEffect(() => {
    const query = search.trim();
    if (query.length === 0) {
      setHitIds(null);
      return undefined;
    }
    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(() => {
      const requestId = nextRequestId('search');
      void getRetrievalBackend()
        .request({ kind: 'search', requestId, input: { labels: searchLabels, query } }, { signal: controller.signal })
        .then((response) => {
          if (disposed || !response.ok || response.kind !== 'search') return;
          setHitIds(new Set(response.ids));
        })
        .catch(() => { /* 旧结果保留：等下一次输入 */ });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchLabels, search]);

  /** 上次学习点（m07036）：最近一次打开过的节点，口径与入口页「继续上次学习」共用。 */
  const lastPoint = useMemo(() => findLastLearningPoint(nodes, states), [nodes, states]);

  const treeNodes = tree?.nodes ?? [];
  const treeSubjects = tree?.subjects ?? [];
  const treeStats = tree?.stats ?? EMPTY_STATS;

  /**
   * 渲染用的节点数组（M11.3）：悬停不再改这里（悬停走 DOM），
   * 所以鼠标移动时这个数组的引用不变 → React Flow 不会重渲染节点，memo 组件 0 次渲染。
   */
  const displayNodes = useMemo<Node[]>(
    () => buildDisplayNodes(layout, { tierFilter, hitIds, mergeMode, mergeSource, flashId }),
    [layout, tierFilter, hitIds, mergeMode, mergeSource, flashId],
  );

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
      boxes.push({
        x: node.position.x,
        y: node.position.y,
        w: node.style.width,
        h: node.style.height,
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
    inst.setCenter(node.position.x + node.style.width / 2, node.position.y + node.style.height / 2, { zoom: 1.35, duration });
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

  /**
   * 边的显隐（M11.3）：只随 hoverId / 全部显示 / 搜索筛选变，不随鼠标在节点内移动变。
   * 常驻的只有主干；关联线与未看线要么开了「全部显示」，要么正在悬停这个点。
   */
  const displayEdges = useMemo<Edge[]>(
    () => buildDisplayEdges(layout, displayNodes, { hoverId, showAllLinks }),
    [layout, displayNodes, hoverId, showAllLinks],
  );

  useEffect(() => {
    if (hitIds === null || layout === null || rf.current === null) return;
    const first = layout.nodes.find((n) => hitIds.has(n.id));
    if (first !== undefined) rf.current.setCenter(first.position.x + 75, first.position.y + 20, { zoom: 1.1, duration: 400 });
  }, [hitIds, layout]);

  /**
   * 悬停（M11.3）：只写 DOM（data-hover-id / data-neighbour / data-hovered + 老类名），
   * 不重算节点 data；React 只在 hoverId 变化时更新一次「画哪些边」。
   */
  const applyHover = useCallback((id: string | null) => {
    applyTreeHoverHighlight(canvasRef.current, layout, id);
  }, [layout]);

  const setHover = useCallback((id: string | null) => {
    hoverRef.current = id;
    setHoverId(id);
    applyHover(id);
  }, [applyHover]);

  const handleNodeEnter = useCallback((_event: ReactMouseEvent, node: Node) => {
    // 难度标尺（band）只是刻度不是知识点，悬停它不该把整张图淡出（m10313）
    if (node.type === 'band') { setHover(null); return; }
    setHover(node.id);
  }, [setHover]);

  const handleNodeLeave = useCallback((_event: ReactMouseEvent, node: Node) => {
    if (hoverRef.current === node.id) setHover(null);
  }, [setHover]);

  // DOM 被 React 重建（搜索/筛选/换布局）后把当前悬停的高亮重新贴上去。
  useEffect(() => {
    applyTreeHoverHighlight(canvasRef.current, layout, hoverId);
  }, [layout, displayNodes, hoverId]);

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
  const overlapCount = useMemo(() => treeNodes.filter((node) => node.subjectIds.length >= 2).length, [treeNodes]);
  const currentSubject = subjectId === undefined ? undefined : treeSubjects.find((subject) => subject.id === subjectId);

  const tierCounts = useMemo(() => {
    const counts = new Map<KnowledgeTier, number>();
    for (const node of treeNodes) counts.set(node.tier, (counts.get(node.tier) ?? 0) + 1);
    return counts;
  }, [treeNodes]);

  const toggleTier = (tier: KnowledgeTier) => setTierFilter((prev) => {
    const next = new Set(prev);
    if (next.has(tier)) next.delete(tier); else next.add(tier);
    return next;
  });

  const virtualize = layout !== null && layout.nodes.length > VIRTUALIZE_THRESHOLD;

  return (
    <div>
      <PageHeader
        eyebrow="谱系"
        title="知识树"
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="outline">{layout !== null ? '关系图谱' : layouting ? '布局计算中…' : '暂无图谱'}</Badge>
            {currentSubject !== undefined ? <Badge tone="outline" icon={<Icon name="book" size={12} />}>{currentSubject.label}</Badge> : null}
            <Badge tone="neutral">{treeStats.total} 节点</Badge>
            {overlapCount > 0 ? (
              <Badge tone="outline" title="这些知识点同时挂在两门学科下（同一份学习记录），切到任一学科都能看到，并会互相提示。">跨学科重叠 {overlapCount}</Badge>
            ) : null}
          </div>
        }
      />

      {layoutNotice !== null ? (
        <div className="mb-3 rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-soft" role="status" data-layout-notice="true">{layoutNotice}</div>
      ) : null}

      {tree === null ? (
        <Card flush className="flex items-center gap-2 p-4 text-sm text-ink-soft" data-layout-pending="true">
          <Icon name="network" size={15} className="text-muted" />
          {layouting ? '正在计算知识树的布局…' : '正在准备知识树…'}
        </Card>
      ) : treeNodes.length === 0 ? (
        <EmptyState
          icon="network"
          title="知识树还是空的"
          action={<Button variant="primary" icon={<Icon name="compass" size={15} />} onClick={() => navigate('/entry')}>去入口开始</Button>}
        />
      ) : (
        <>
          {treeSubjects.length >= 2 ? (
            <Card flush className="mb-4 flex flex-wrap items-center gap-2 p-3">
              <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted">
                <Icon name="book" size={13} />学科分图
              </span>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按学科分图">
                <Chip selected={subjectId === undefined} onClick={() => setSubjectId(undefined)}>全部学科</Chip>
                {treeSubjects.map((subject) => (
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
              <TextInput className="h-9 pl-9" placeholder="搜索节点" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索节点" />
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
            <Button variant={mergeMode ? 'primary' : 'secondary'} size="sm" icon={<Icon name="link" size={14} />} onClick={(event) => { mergeTriggerRef.current = event.currentTarget; if (mergeMode) exitMerge(); else { setMergeMode(true); setMergeMsg(null); } }}>{mergeMode ? '退出合并' : '合并重复节点'}</Button>
          </Card>

          {/* 画布 + 右侧栏（用户 m05722：统计和图例都放到知识树页面右侧，删掉掌握度图例与所有解释小字） */}
          <div className={['flex flex-col gap-4 lg:flex-row lg:items-stretch', treeSubjects.length >= 2 ? 'lg:h-[clamp(480px,calc(100vh-430px),900px)]' : 'lg:h-[clamp(520px,calc(100vh-350px),940px)]'].join(' ')}>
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
              onlyRenderVisibleElements={virtualize}
              onNodeClick={(_e, node) => {
                if (node.type === 'pending') { void openPending(node.data as PendingData); return; }
                if (node.type !== 'concept') return;
                if (mergeMode) { handleMergeClick(node.id); return; }
                navigate('/node/' + encodeURIComponent(node.id));
              }}
              onInit={(inst) => { rf.current = inst; }}
              onMove={(_event, viewport) => setZoom(viewport.zoom)}
              onMoveEnd={() => {
                // 视口裁剪（>800 节点）会把滚出屏幕的节点卸载再重建；悬停高亮是命令式写 DOM 的，
                // pan/zoom 停下来要重新贴一次，否则新挂载的邻域节点不带淡出。
                if (hoverRef.current !== null) applyHover(hoverRef.current);
              }}
              onNodeContextMenu={onNodeContextMenu}
              onNodeMouseEnter={handleNodeEnter}
              onNodeMouseLeave={handleNodeLeave}
              onPaneClick={() => { setHover(null); setContextMenu(null); }}
              minZoom={0.2}
              maxZoom={2.6}
              nodesDraggable={false}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} size={1} color="var(--color-line-strong)" />
              <Controls showInteractive={false} />

            </ReactFlow>
            {contextMenu !== null ? (() => {
              const node = nodes[contextMenu.nodeId];
              if (node === undefined) return null;
              return (
                <ContextMenu
                  x={contextMenu.x}
                  y={contextMenu.y}
                  onClose={() => setContextMenu(null)}
                  items={[
                    {
                      id: 'open',
                      label: '进入学习',
                      icon: 'chevron-right',
                      onSelect: () => navigate('/node/' + encodeURIComponent(contextMenu.nodeId)),
                    },
                    {
                      id: 'preview',
                      label: '悬浮详细',
                      icon: 'layers',
                      onSelect: () => openNodeDetail(contextMenu.nodeId),
                    },
                    {
                      id: 'bookmark',
                      label: isBookmarked(bookmarks, node.canonicalKey) ? '取消收藏' : '收藏',
                      icon: 'bookmark-plus',
                      onSelect: () => toggleNodeBookmark(node),
                    },
                  ]}
                />
              );
            })() : null}
            {details.map((item, index) => (
              <FloatingDetailWindow
                key={item.key}
                spec={item.spec}
                stackIndex={index}
                onClose={() => closeDetail(item.key)}
                onOpenPage={(spec) => {
                  if (spec.kind === 'term') navigate('/term/' + encodeURIComponent(spec.termKey));
                  else navigate('/node/' + encodeURIComponent(spec.nodeId));
                }}
                onOpenTerm={(termKey, context) => openDetail({ kind: 'term', termKey, label: termKey, context })}
                onOpenConcept={openConceptWindow}
              />
            ))}
              {/* 统计浮在画布右下角（用户 m05820：统计不放右侧栏，放到上面那块画布的右下角） */}
              <div className="pointer-events-none absolute bottom-3 right-3 z-10 max-w-[calc(100%-1.5rem)] rounded-lg border border-line bg-surface/95 px-3 py-2 shadow-card" data-stats-overlay="true">
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted"><Icon name="chart" size={12} />统计</p>
                <p className="mt-0.5 text-xs leading-5 text-ink-soft">共 {treeStats.total} · 已学 {treeStats.learned} · 薄弱 {treeStats.weak} · 掌握 {treeStats.mastered} · 未接触 {treeStats.untouched}</p>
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
        <Modal labelledBy="merge-dialog-title" onClose={() => setMergeConfirm(null)} returnFocusTo={mergeTriggerRef.current}>
          <MergeConfirmBody nodes={nodes} target={mergeConfirm.target} duplicate={mergeConfirm.duplicate} onConfirm={doMerge} />
        </Modal>
      ) : null}
    </div>
  );
}

function MergeConfirmBody({ nodes, target, duplicate, onConfirm }: {
  nodes: Record<string, { label: string }>;
  target: string;
  duplicate: string;
  onConfirm: () => void;
}) {
  const dismiss = useModalDismiss();
  return (
    <Card className="anim-pop relative z-10 w-full max-w-sm shadow-pop">
      <h3 id="merge-dialog-title" className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="link" size={17} />合并重复节点</h3>
      <p className="text-sm text-ink-soft">把「{nodes[duplicate]?.label ?? duplicate}」合并进「{nodes[target]?.label ?? target}」？</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={dismiss}>取消</Button>
        <Button variant="primary" size="sm" onClick={onConfirm}>确认合并</Button>
      </div>
    </Card>
  );
}
