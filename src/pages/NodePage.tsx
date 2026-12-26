import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { MarkdownView } from '@/components/ui/MarkdownView';
import { ContentSkeleton } from '@/components/ui/Skeleton';
import { isContentUpdating, shouldShowContentSkeleton } from '@/lib/contentView';
import { createStreamRenderScheduler, type StreamRenderScheduler } from '@/lib/streamRenderScheduler';
import { EmptyState, ErrorState } from '@/components/ui/StateViews';
import { MasteryDot, MASTERY_LABEL } from '@/components/ui/MasteryDot';
import { XpBar } from '@/components/ui/GameHud';
import { DifficultyMeter } from '@/components/ui/DifficultyMeter';
import { DIFFICULTY_META, nodeDepthOf, resolveNodeDifficulty } from '@/services/difficulty';
import { collectQuizGaps } from '@/services/quizPortrait';
import { ContextMenu } from '@/components/floating/ContextMenu';
import { FloatingDetailWindow, type FloatingDetailSpec } from '@/components/floating/FloatingDetailWindow';
import { capWindows } from '@/components/floating/geometry';
import { resolveConceptNodeWithAliases } from '@/services/identity';
import { ExampleCallout, ExamplePlaceholder } from '@/components/ExampleCallout';
import { GenealogyDrawer } from '@/components/GenealogyDrawer';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { isBookmarked, pendingCount, useBookmarkStore } from '@/stores/bookmarkStore';
import { useAppBack, useTrailNavigate } from '@/lib/appNav';
import { useSettingsStore } from '@/stores/settingsStore';
import { RELATION_META } from '@/lib/demo';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { buildSubjectIndex } from '@/services/subjects';
import { stripDuplicateHeading, stripExampleSection } from '@/services/markup';
import { generateCandidateBatch } from '@/services/candidateEngine';
import { openCandidatePage } from '@/services/candidateSelection';
import { toggleCandidateBookmark, toggleKeywordBookmark, toggleNodeBookmark } from '@/services/bookmarks';
import { ensureNodeContent, isMockContent } from '@/services/nodeContent';
import { activeUserMark, recordCorrection, recordNodeOpen, recordNodeStudied, setUserMark, type UserMark } from '@/services/genealogy';
import { openNodeContent, openTermDetail, openTree, saveScrollTop, trailEntries } from '@/services/viewNavigator';
import { openKeyword } from '@/services/keywordNav';
import type { CandidateBatch, CandidateItem, Confidence, NodeContent, UserNodeState, ViewStackEntry, ViewType } from '@/types';

const CONF_TONE: Record<Confidence, 'success' | 'warning' | 'danger'> = { high: 'success', medium: 'warning', low: 'danger' };
const CONF_LABEL: Record<Confidence, string> = { high: '高置信', medium: '中置信', low: '低置信' };
/** 面包屑里非内容层视图的中文名（否则会露出 'quiz' / 'tree' 这类内部类型名）。 */
const VIEW_LABEL: Record<ViewType, string> = {
  entry: '入口',
  onboarding: '自述',
  quiz: '测量',
  'node-content': '内容',
  'term-detail': '术语',
  tree: '知识树',
};

const MARKS = [
  ['understood', 'check', '理解'],
  ['blurry', 'info', '模糊'],
  ['confused', 'x', '没懂'],
] as const;

/**
 * 节点内容页（§9.4，M2 接线）：
 * - 懒生成：进入才调 T6（流式），命中节点缓存不再烧 token；
 * - 候选批：candidateEngine（配比 / 掌握度过滤 / 历史 label 排除 / H5 整批换）；
 * - 点候选：candidateSelection 解析 canonicalKey + T9 别名 → 建壳节点 + 连边 + 压栈；
 * - 术语弹窗不压栈、详细页压栈（H8/H9）；标记 / 纠错写真实谱系证据（§6.4）。
 */
export function NodePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const back = useAppBack();
  const goTrail = useTrailNavigate();
  const mockMode = useSettingsStore((s) => s.mockMode);

  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const stack = useViewStore((s) => s.stack);

  const routeKey = decodeURIComponent(id ?? '');
  const node = useMemo(() => {
    if (nodes[routeKey] !== undefined) return nodes[routeKey];
    // 标记里的 [[kw:canonicalKey]] / 旧链接按 canonicalKey 兜底解析
    const key = canonicalKeyOf(routeKey);
    return Object.values(nodes).find((n) => n.canonicalKey === key || n.canonicalKey === routeKey);
  }, [nodes, routeKey]);
  const nodeId = node?.id;
  const state: UserNodeState | undefined = nodeId === undefined ? undefined : states[nodeId];
  /** 难度（m06170）：模型给的最可信，缺了按主父链深度估算，界面上如实区分「估算」。 */
  const nodeDifficulty = useMemo(
    () => (node === undefined ? undefined : resolveNodeDifficulty(node, nodeDepthOf(nodes, node.id))),
    [node, nodes],
  );
  /** 这个知识点属于哪几门学科（m04332：两门学科共用同一节点时给「跨学科」提示）。 */
  const subjectIndex = useMemo(() => buildSubjectIndex(nodes, edges), [nodes, edges]);
  const subjectLabels = nodeId === undefined ? [] : (subjectIndex.subjectLabelsOf.get(nodeId) ?? []);

  const [content, setContent] = useState<NodeContent | null>(null);
  const [streaming, setStreaming] = useState('');
  // 流式快照每 100ms 最多提交一次完整 Markdown 解析；完成时仍用校验后的 content。
  const streamRenderRef = useRef<StreamRenderScheduler | null>(null);
  if (streamRenderRef.current === null) streamRenderRef.current = createStreamRenderScheduler(setStreaming);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [cacheHit, setCacheHit] = useState(false);

  const [batch, setBatch] = useState<CandidateBatch | null>(null);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [candidateNote, setCandidateNote] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  /** 这次 tick 是给哪个节点的刷新：避免换节点后把上一个请求当成本页刷新重烧。 */
  const refreshForNodeRef = useRef<string | null>(null);
  /** 本页已换走的批次（最新在末尾），用于和入口页一致地「看回上一批」。 */
  const [batchHistory, setBatchHistory] = useState<Array<{ batch: CandidateBatch; note: string | null }>>([]);
  const batchRef = useRef<CandidateBatch | null>(null);
  const candidateNoteRef = useRef<string | null>(null);

  /** 右键菜单（M8.1）：术语/关键词胶囊各一套菜单，锚点是鼠标位置。 */
  const [termMenu, setTermMenu] = useState<{ x: number; y: number; termKey: string } | null>(null);
  const [kwMenu, setKwMenu] = useState<{ x: number; y: number; key: string; text?: string } | null>(null);
  /** 悬浮详细窗（M8.1）：最多 3 个，不导航不压栈。 */
  const [details, setDetails] = useState<Array<{ key: string; spec: FloatingDetailSpec }>>([]);
  const [drawer, setDrawer] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionText, setCorrectionText] = useState('');
  /** 判断回执：一次操作一条，可撤回；同一判断重复按则是无操作。 */
  const [markNotice, setMarkNotice] = useState<{ message: string; undo?: () => void } | null>(null);
  /** 书签动作的回执（收藏/取消/重开），显示在顶栏下方。 */
  const [bookmarkNote, setBookmarkNote] = useState<string | null>(null);
  /** M7.1：点正文关键词时的忙碌键与失败提示（以前点了没反应/掉进未知节点页）。 */
  const [kwOpening, setKwOpening] = useState<string | null>(null);
  const [kwError, setKwError] = useState<string | null>(null);
  /** M7.1：未知节点页「仍然学这个关键词」的忙碌与失败提示。 */
  const [unknownBusy, setUnknownBusy] = useState(false);
  const [unknownError, setUnknownError] = useState<string | null>(null);
  /** M13.6：定向直达（?via=direct）进内容页时给一条「还没做边界诊断」提示 + 补测入口（不写证据、不改掌握度、不落库）。 */
  const [searchParams] = useSearchParams();
  const viaDirect = searchParams.get('via') === 'direct';
  const [directNoticeDismissed, setDirectNoticeDismissed] = useState(false);
  useEffect(() => { setDirectNoticeDismissed(false); }, [nodeId]);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const bookmarkPending = pendingCount(bookmarks);

  // 换节点：候选和回执属于上一站，不能短暂冒充这一页的现状。
  useEffect(() => {
    setBatch(null);
    setBatchHistory([]);
    setCandidateNote(null);
    setMarkNotice(null);
  }, [nodeId]);

  const requestRef = useRef(0);
  const contentAbortRef = useRef<AbortController | null>(null);
  const enteredAtRef = useRef<number>(Date.now());
  const reachedBottomRef = useRef(false);
  const studiedRef = useRef(false);

  const loadContent = useCallback(
    async (force: boolean) => {
      if (nodeId === undefined) return;
      requestRef.current += 1;
      const token = requestRef.current;
      contentAbortRef.current?.abort();
      const controller = new AbortController();
      contentAbortRef.current = controller;
      setContentError(null);
      setContentLoading(true);
      streamRenderRef.current?.cancel();
      setStreaming('');
      try {
        const result = await ensureNodeContent(nodeId, {
          ...(force ? { force: true } : {}),
          signal: controller.signal,
          onDelta: (snapshot) => {
            if (requestRef.current !== token) return;
            streamRenderRef.current?.schedule(snapshot);
          },
        });
        if (requestRef.current !== token) return;
        streamRenderRef.current?.cancel();
        setContent(result.content);
        setCacheHit(result.cacheHit);
        setStreaming('');
      } catch (caught) {
        if (requestRef.current !== token || controller.signal.aborted) return;
        streamRenderRef.current?.cancel();
        setContentError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (requestRef.current === token) setContentLoading(false);
        if (contentAbortRef.current === controller) contentAbortRef.current = null;
      }
    },
    [nodeId],
  );

  useEffect(() => () => {
    requestRef.current += 1;
    contentAbortRef.current?.abort();
    contentAbortRef.current = null;
    streamRenderRef.current?.cancel();
  }, []);

  // 进入节点：记一条 behavior 证据 + 懒生成正文（有缓存则不重复调 T6）
  useEffect(() => {
    if (node === undefined) return undefined;
    enteredAtRef.current = Date.now();
    reachedBottomRef.current = false;
    studiedRef.current = false;
    setBookmarkNote(null);
    recordNodeOpen(node.id);
    // 书签（m09891）：打开即算「已学」，把对应书签标掉并回填 nodeId（候选书签落点后才知道它是哪个节点）。
    // 无变化时 store 不写，不会触发多余的自动保存。
    useBookmarkStore.getState().markDoneFor(node.id, node.canonicalKey);
    // 非 mock 模式下忽略 mock 时期生成的正文（避免看到「演示关卡（mock）」这类文案）
    setContent(node.content !== undefined && !(mockMode !== true && isMockContent(node.content)) ? node.content : null);
    void loadContent(false);
    // 回退 / 重进恢复滚动现场（§6.3 / H6 只退视图但保留现场，审计 MINOR-14）
    const savedScroll = useViewStore.getState().stack.find((e) => e.nodeId === node.id)?.scrollTop ?? 0;
    if (savedScroll > 0) window.requestAnimationFrame(() => window.scrollTo(0, savedScroll));

    const timer = window.setInterval(() => {
      if (studiedRef.current) return;
      const dwellMs = Date.now() - enteredAtRef.current;
      if (dwellMs < 20_000) return;
      studiedRef.current = true;
      recordNodeStudied(node.id, { dwellMs, reachedBottom: reachedBottomRef.current });
    }, 4_000);

    let lastScrollSave = 0;
    const onScroll = () => {
      const doc = document.documentElement;
      if (doc.scrollTop + window.innerHeight >= doc.scrollHeight - 64) reachedBottomRef.current = true;
      // 节流记录滚动位置到栈顶视图（回退恢复用），避免每次 scroll 都写 store
      const now = Date.now();
      if (now - lastScrollSave >= 250) {
        lastScrollSave = now;
        saveScrollTop(window.scrollY);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('scroll', onScroll);
      requestRef.current += 1;
      contentAbortRef.current?.abort();
      contentAbortRef.current = null;
      if (!studiedRef.current) {
        recordNodeStudied(node.id, {
          dwellMs: Date.now() - enteredAtRef.current,
          reachedBottom: reachedBottomRef.current,
        });
      }
    };
    // 只按节点 id 重跑：正文写回会更新 nodes 对象，但不应触发重新生成
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, loadContent]);

  // 候选批：进入节点生成一批；刷新走 refresh=true（H5 整批换 + 交集≥3 重试）
  useEffect(() => {
    if (nodeId === undefined) return undefined;
    const isRefresh = refreshForNodeRef.current === nodeId;
    refreshForNodeRef.current = null;
    // 回退 / 重进已有候选批的节点：复用栈顶记录的 batchId，不重烧 T5（审计 MAJOR-8）。
    // 刷新（refreshTick>0）仍整批重生成（H5）。
    if (!isRefresh) {
      const stack = useViewStore.getState().stack;
      const top = stack[stack.length - 1];
      const candidateBatch = top?.nodeId === nodeId && top.batchId !== undefined
        ? useCognitionStore.getState().batches[top.batchId]
        : undefined;
      // 批次必须真的属于这一页：点候选时压栈记的是**父节点**的 batchId（openCandidatePage），
      // 不加这个守卫就会把父节点的候选摆到子节点页上（从书签「开始学」也走同一条路）。
      const reused = candidateBatch !== undefined && candidateBatch.parentNodeId === nodeId ? candidateBatch : undefined;
      if (reused !== undefined) {
        setBatch(reused);
        setCandidatesError(null);
        setCandidateNote(null);
        setCandidatesLoading(false);
        return undefined;
      }
    }
    let cancelled = false;
    const controller = new AbortController();
    setCandidatesLoading(true);
    setCandidatesError(null);
    generateCandidateBatch({ parentNodeId: nodeId, signal: controller.signal, ...(isRefresh ? { refresh: true } : {}) })
      .then((result) => {
        if (cancelled) return;
        const previous = batchRef.current;
        const previousNote = candidateNoteRef.current;
        if (isRefresh && previous !== null && previous.id !== result.batch.id) {
          setBatchHistory((history) => [...history, { batch: previous, note: previousNote }]);
        }
        batchRef.current = result.batch;
        setBatch(result.batch);
        useViewStore.getState().patchTop({ batchId: result.batch.id });
        const notes: string[] = [];
        if (result.filteredOut > 0) notes.push('已过滤 ' + result.filteredOut + ' 个不够格候选（已掌握 / 重复）');
        if (result.regenerated) notes.push('与本批交集过大，已重新生成一次');
        const note = notes.length > 0 ? notes.join(' · ') : null;
        candidateNoteRef.current = note;
        setCandidateNote(note);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setCandidatesError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (!cancelled) setCandidatesLoading(false);
      });
    return () => { cancelled = true; controller.abort(); };
  }, [nodeId, refreshTick]);

  const refreshCandidates = () => {
    if (candidatesLoading || nodeId === undefined || refreshForNodeRef.current === nodeId) return;
    refreshForNodeRef.current = nodeId;
    setRefreshTick((n) => n + 1);
  };

  /** 看回上一批：恢复当时的五条和过滤回执，并把栈顶指回旧 batch，退出重进也不重烧。 */
  const showPreviousBatch = () => {
    if (candidatesLoading) return;
    const previous = batchHistory[batchHistory.length - 1];
    if (previous === undefined) return;
    batchRef.current = previous.batch;
    candidateNoteRef.current = previous.note;
    setBatch(previous.batch);
    setCandidateNote(previous.note);
    setBatchHistory((history) => history.slice(0, -1));
    useViewStore.getState().patchTop({ batchId: previous.batch.id });
  };

  const openCandidate = async (item: CandidateItem) => {
    if (batch === null || opening !== null) return;
    setOpening(item.canonicalKey);
    setCandidatesError(null);
    try {
      const result = await openCandidatePage(batch.id, item.canonicalKey);
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setCandidatesError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setOpening(null);
    }
  };

  /**
   * 正文里点关键词 = 从当前节点往下钻（M7.1）：
   * openKeyword 内部做「确定性归一 + 别名判定 → 复用或新建 → 连父边 → 压栈」，
   * 必须记下父子关系，否则知识树里这些节点会变成互不相干的根
   * （2026-12-08 用户 m02962「没有先后顺序」的直接原因，见 OUTLINE §12.am）。
   * 失败不再静默：给出可读提示，不让用户以为点了没反应。
   */
  const openKw = async (key: string, displayText?: string) => {
    if (kwOpening !== null) return;
    setKwOpening(key);
    setKwError(null);
    try {
      const result = await openKeyword({
        key,
        ...(displayText === undefined ? {} : { displayText }),
        ...(nodeId === undefined ? {} : { parentNodeId: nodeId }),
      });
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setKwError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setKwOpening(null);
    }
  };

  /** 开一个悬浮详细窗（M8.1）：同一目标只留一个窗，最多 3 个（旧的自动关）。 */
  const openDetail = (spec: FloatingDetailSpec) => {
    const key = spec.kind === 'term' ? 'term:' + spec.termKey : 'node:' + spec.nodeId;
    setDetails((list) => capWindows([...list.filter((item) => item.key !== key), { key, spec }]));
  };
  const closeDetail = (key: string) => setDetails((list) => list.filter((item) => item.key !== key));

  /** 术语简介：m11613 图三之后简介也进悬浮窗（brief tab），不再弹居中模态。 */
  const openTermBrief = (key: string) => {
    if (nodeId !== undefined) useCognitionStore.getState().recordTermOpen(nodeId, key);
    openDetail({ kind: 'term', termKey: key, label: key, context: node?.label ?? '知识导航', tab: 'brief' });
  };

  /** 术语「悬浮详细」：T8 详情，不压栈、不导航（H9 只对点击「详细」生效）。 */
  const openTermWindow = (key: string) => {
    if (nodeId !== undefined) useCognitionStore.getState().recordTermOpen(nodeId, key);
    openDetail({ kind: 'term', termKey: key, label: key, context: node?.label ?? '知识导航' });
  };

  /** 关键词「悬浮详细」：先复用/建点（不连父边、不进栈），再开窗。 */
  const openKwWindow = async (key: string, displayText?: string) => {
    try {
      const result = await resolveConceptNodeWithAliases({
        label: displayText?.trim() || key,
        granularity: 2,
        ...(nodeId === undefined ? {} : { parentNodeId: nodeId }),
      });
      const label = useCognitionStore.getState().nodes[result.nodeId]?.label ?? (displayText ?? key);
      openDetail({ kind: 'concept', nodeId: result.nodeId, label });
    } catch (caught) {
      setKwError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  /** 右键菜单里的「复制」：剪贴板权限可能被拒，失败也给回执，不静默。 */
  const copyLabel = async (label: string, what: string) => {
    try {
      await navigator.clipboard.writeText(label);
      setBookmarkNote('已复制' + what + '「' + label + '」');
    } catch {
      setBookmarkNote('复制失败：浏览器没给剪贴板权限，可以手动选中复制。');
    }
  };

  /**
   * 未知节点页的唯一建点入口（M7.1④）：不在路由加载时自动建点（乱码/错链不该污染谱系），
   * 只有用户明确点了「仍然学这个关键词」才复用或新建，然后进入内容页。
   */
  const startUnknownKeyword = async () => {
    if (unknownBusy) return;
    const label = routeKey.trim();
    if (label.length === 0) {
      setUnknownError('这个链接里没有关键词，回入口重新开始吧。');
      return;
    }
    setUnknownBusy(true);
    setUnknownError(null);
    try {
      const result = await openKeyword({ key: routeKey, displayText: routeKey });
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setUnknownError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setUnknownBusy(false);
    }
  };

  /** 候选卡上的书签：不建节点、不烧 token（H4），只把候选信息 + 收藏位置存起来。 */
  const bookmarkCandidate = (item: CandidateItem) => {
    if (batch === null) return;
    const result = toggleCandidateBookmark(batch, item);
    setBookmarkNote(result.added
      ? (result.reopened
        ? '已把「' + item.label + '」标回待学，收藏位置更新到这一页。'
        : '已收藏「' + item.label + '」。学完别的之后，从书签回这一页就能接着挑剩下的。')
      : '已取消收藏「' + item.label + '」。');
  };

  /** 正文 [[kw]] 胶囊右半边的书签：同样不建节点。 */
  const bookmarkKw = (key: string, displayText?: string) => {
    const label = displayText ?? key;
    const result = toggleKeywordBookmark(key, displayText);
    setBookmarkNote(result.added ? '已收藏「' + label + '」。' : '已取消收藏「' + label + '」。');
  };

  /** 标题旁「收藏这个知识点」。 */
  const bookmarkCurrent = () => {
    if (node === undefined) return;
    const result = toggleNodeBookmark(node);
    setBookmarkNote(result.added ? '已收藏当前知识点「' + node.label + '」。' : '已取消收藏「' + node.label + '」。');
  };

  const mark = (value: UserMark) => {
    if (nodeId === undefined) return;
    const label = (m: UserMark) => MARKS.find(([key]) => key === m)?.[2] ?? m;
    const previous = activeUserMark(useCognitionStore.getState().states[nodeId]);
    const result = setUserMark(nodeId, value);
    if (!result.changed) {
      setMarkNotice({ message: '现在已是「' + label(value) + '」，这次没有再重复记一笔。' });
      return;
    }
    setMarkNotice({
      message: previous === undefined
        ? '已记为「' + label(value) + '」。'
        : '已把判断从「' + label(previous) + '」改为「' + label(value) + '」，旧判断被替换，测验记录仍保留。',
      undo: () => {
        const restored = result.undo();
        setMarkNotice({
          message: restored ? '已撤销这次标记，恢复到点击前的学习状态。' : '没有撤销：之后又写入了新的学习记录，请以现在的状态为准。',
        });
      },
    });
  };

  const submitCorrection = async () => {
    if (nodeId === undefined) return;
    const text = correctionText.trim();
    if (text.length === 0) return;
    recordCorrection(nodeId, text);
    setCorrectionOpen(false);
    setCorrectionText('');
    await loadContent(true);
  };

  const quizSessions = useCognitionStore((s) => s.quizSessions);
  const quizGap = node === undefined ? undefined : collectQuizGaps(quizSessions, { mockMode }).get(node.canonicalKey);
  const items = batch?.items ?? [];
  /** 按钮回显的是「我按过的判断」，不是 quiz 推断出的掌握度。 */
  const currentMark = activeUserMark(state);
  const lastQuizEvidence = [...(state?.evidence ?? [])].reverse().find(
    (item) => item.source === 'quiz' && item.delta?.mastery !== undefined && item.delta.mastery !== 'unknown',
  );

  // 键盘：1–9 选候选、Shift+1–9 收藏候选、S 收藏当前知识点（m11613 从 B 改过来）、R 刷新、Esc 关浮层（输入框内不拦截）
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      // Ctrl/⌘/Alt+R 是浏览器刷新等系统快捷键：不抢，也不吞默认行为。
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') { setDrawer(false); setCorrectionOpen(false); return; }
      if ((event.key === 'r' || event.key === 'R') && !event.repeat) { refreshCandidates(); return; }
      if (event.key === 's' || event.key === 'S') { bookmarkCurrent(); return; }
      // Shift+数字时 event.key 会变成 !@#…（US 布局），所以用 event.code 认数字行，跨布局一致
      const digit = /^Digit([1-9])$/.exec(event.code);
      const n = digit !== null ? Number(digit[1]) : Number(event.key);
      if (n >= 1 && n <= 9) {
        const item = items[n - 1];
        if (item === undefined) return;
        if (event.shiftKey) bookmarkCandidate(item);
        else void openCandidate(item);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  if (node === undefined) {
    return (
      <div>
        <PageTopBar onBack={back} crumbs={[]} currentNodeLabel="未知节点" onTree={() => { openTree(); navigate('/tree'); }} onDrawer={() => setDrawer(true)} onBookmarks={() => navigate('/bookmarks')} bookmarkCount={bookmarkPending} />
        <EmptyState
          icon="search"
          title="没有找到这个节点"
          description={'节点「' + routeKey + '」不在当前工作副本里'}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="primary" loading={unknownBusy} onClick={() => void startUnknownKeyword()}>仍然学这个关键词</Button>
              <Button variant="secondary" onClick={back}>返回上一站</Button>
              <Button variant="ghost" onClick={() => navigate('/entry')}>回入口</Button>
              <Button variant="ghost" onClick={() => navigate('/tree')}>看知识树</Button>
            </div>
          }
        />
        {unknownError !== null ? (
          <p className="mt-3 text-center text-sm text-warning" role="alert">{unknownError}</p>
        ) : null}
        <GenealogyDrawer open={drawer} onClose={() => setDrawer(false)} />
      </div>
    );
  }

  // 流式阶段：既有旧正文（重新生成）时也优先显示正在写的新正文，避免两张正文同时在场
  const streamingNow = contentLoading && streaming.length > 0;

  // M13.6：补测基准方向 = 学科根（没有就用节点自身 label）；path = 父链 label（EntryPage 同款 / 编码）。
  const directBaseLabel = subjectLabels[0] ?? node.label;
  const directParentLabels: string[] = [];
  {
    let cursor = node.parentIds[0];
    const seen = new Set<string>([node.id]);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const parent = nodes[cursor];
      if (parent === undefined) break;
      directParentLabels.unshift(parent.label);
      cursor = parent.parentIds[0];
    }
  }
  const directPath = directParentLabels.length > 0 ? directParentLabels.join(' / ') : directBaseLabel;
  const goDiagnoseFromDirect = () => {
    navigate('/quiz?direction=' + encodeURIComponent(directBaseLabel) + '&entry=direct&path=' + encodeURIComponent(directPath));
  };

  // 标题区在「生成中 / 完成后」共用：完成后不要因为标题、徽章插进来而把正文整体往下推（m07797）
  const currentBookmarked = isBookmarked(bookmarks, node.canonicalKey);
  const nodeHeading = (
    <>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">{node.label}</h1>
        <button
          type="button"
          onClick={bookmarkCurrent}
          aria-pressed={currentBookmarked}
          aria-label={currentBookmarked ? '取消收藏当前知识点' : '把当前知识点收进书签（S）'}
          title={currentBookmarked ? '已在书签里（点一下取消）' : '收进书签，稍后再学（S）'}
          className={[
            'pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 sticker',
            currentBookmarked
              ? 'border-teal bg-teal text-on-solid'
              : 'border-line bg-surface text-muted hover:border-teal/60 hover:text-teal',
          ].join(' ')}
        >
          <Icon name={currentBookmarked ? 'bookmark-check' : 'bookmark-plus'} size={15} />
        </button>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge tone="outline" icon={<MasteryDot mastery={state?.mastery ?? 'unknown'} size={8} />}>
          当前掌握：{MASTERY_LABEL[state?.mastery ?? 'unknown']}
        </Badge>
        <span className="text-xs leading-5 text-muted">
          {content === null
            ? '正在准备正文…'
            : quizGap
              ? '上次自测有 ' + quizGap.count + ' 处没答对；先读正文，读完后在文末重新判断。'
              : '读正文；读完后在文末选择「理解」「模糊」或「没懂」。'}
        </span>
      </div>

      {/* U11：难度、学科、置信度、历史错题都收进一个可展开的摘要；不删信息，只让首屏先回答「这是什么、下一步做什么」。 */}
      <details className="mb-4 rounded-md border border-line bg-sunken/40 px-3 py-2.5">
        <summary className="cursor-pointer text-sm font-medium text-ink-soft">
          更多状态与学习记录
          {quizGap ? <span className="ml-2 text-xs font-normal text-warning">自测错点 ×{quizGap.count}</span> : null}
        </summary>
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" icon={<Icon name="layers" size={12} />}>粒度 {node.granularity}</Badge>
            {nodeDifficulty !== undefined ? (
              <Badge
                tone="outline"
                title={
                  '难度：' + DIFFICULTY_META[nodeDifficulty.level].label + '（' + nodeDifficulty.level + '/5）· '
                  + DIFFICULTY_META[nodeDifficulty.level].hint
                  + (nodeDifficulty.source === 'structure'
                    ? '\n这是按层级估算的（模型还没给这个概念打分）——打开正文后会由模型给出更准的难度。'
                    : '\n模型根据前置依赖与推理步数判断。')
                }
                aria-label={'难度 ' + DIFFICULTY_META[nodeDifficulty.level].label + ' ' + nodeDifficulty.level + '/5'}
              >
                <span className="inline-flex items-center gap-1.5"><DifficultyMeter level={nodeDifficulty.level} size="xs" />难度 {DIFFICULTY_META[nodeDifficulty.level].label}</span>
              </Badge>
            ) : null}
            {subjectLabels.length > 0 ? <Badge tone="neutral" icon={<Icon name="book" size={12} />}>学科 {subjectLabels.join(' · ')}</Badge> : null}
            {subjectLabels.length > 1 ? (
              <Badge
                tone="outline"
                icon={<Icon name="link" size={12} />}
                title={'跨学科重叠：这个知识点同时属于 ' + subjectLabels.join('、') + '，两门学科的图谱里都会出现它，学习记录也共用同一份（不是两份进度）。'}
              >
                跨学科重叠
              </Badge>
            ) : null}
            {content !== null ? <Badge tone={CONF_TONE[content.confidence]}>{CONF_LABEL[content.confidence]}</Badge> : null}
            {isContentUpdating({ hasContent: content !== null, contentLoading }) && !streamingNow ? (
              <Badge tone="outline" icon={<Icon name="refresh" size={12} />} title="这份正文需要按最新规则重新生成一次；旧内容先留着看，新内容到了会整块替换。">
                更新中
              </Badge>
            ) : null}
            {cacheHit ? <Badge tone="outline" title="这份内容本地已有生成结果，直接复用、没有再花 token。想换一版就点侧栏「重新生成」（会忽略缓存真重烧）。">缓存命中</Badge> : null}
          </div>
          <p className="text-xs text-muted">
            {node.kind === 'direction' ? '方向' : node.kind === 'term' ? '术语' : '关键词'} · 访问 {state?.visitCount ?? 0} 次
            {state?.evidence.length ? ' · 证据 ' + state.evidence.length + ' 条' : ''}
          </p>
          <div className="rounded-md border border-line bg-surface p-3">
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-ink"><Icon name="campfire" size={14} className="text-warning" />这篇的学习进展</p>
            <XpBar value={state?.confidence ?? 0} label={'掌握 · ' + MASTERY_LABEL[state?.mastery ?? 'unknown']} />
            <p className="text-[11px] text-muted">证据 {state?.evidence.length ?? 0} 条 · 访问 {state?.visitCount ?? 0} 次</p>
          </div>
          {quizGap?.last ? (
            <Card className="border-2 border-dashed border-warning bg-warning-soft/50 p-4">
              <p className="flex items-center gap-1.5 text-xs font-extrabold text-warning"><Icon name="alert" size={14} />这关你自测时栽过（{quizGap.count} 次）</p>
              <p className="mt-2 text-sm text-ink">{quizGap.last.prompt}</p>
              <p className="mt-1 text-xs text-muted">当时：{quizGap.last.kind === 'dont-know' ? '标记不会' : quizGap.last.userAnswer} · 正确：{quizGap.last.correctAnswer}</p>
              <p className="mt-1 text-xs leading-5 text-ink-soft">{quizGap.last.explanation}</p>
              <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="ghost" icon={<Icon name="scroll" size={14} />} onClick={() => navigate('/quiz?session=' + encodeURIComponent(quizGap.sessionId))}>回看那次报告</Button><Button size="sm" variant="ghost" icon={<Icon name="chest" size={14} />} onClick={() => navigate('/mistakes')}>错题本重练</Button></div>
            </Card>
          ) : null}
        </div>
      </details>
    </>
  );

  return (
    <div>
      <PageTopBar
        onBack={back}
        // 面包屑不显示知识树这种中转视图：从「机器学习」绕到树再进「强化学习」，链上只留「机器学习 › 强化学习」（m07198）
        crumbs={trailEntries(stack).map((entry) => ({
          // 测量/自述这类过程视图用固定名字（否则会和前后两个「计算机」节点标题连成一片）
          label: entry.type === 'quiz' || entry.type === 'onboarding'
            ? VIEW_LABEL[entry.type]
            : nodes[entry.nodeId ?? '']?.label ?? VIEW_LABEL[entry.type] ?? '节点',
          entry,
        }))}
        onCrumb={goTrail}
        currentNodeLabel={node.label}
        onTree={() => { openTree(); navigate('/tree'); }}
        onDrawer={() => setDrawer(true)}
        onBookmarks={() => navigate('/bookmarks')}
        bookmarkCount={bookmarkPending}
      />
      {bookmarkNote ? (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-teal/30 bg-teal-soft px-3.5 py-2 text-[13px] leading-5 text-ink-soft" role="status">
          <Icon name="bookmark-check" size={14} className="mt-0.5 shrink-0 text-teal" />
          <span className="min-w-0 flex-1">{bookmarkNote}</span>
          <button type="button" className="shrink-0 rounded px-1 text-muted hover:text-ink" onClick={() => navigate('/bookmarks')}>
            看书签
          </button>
        </p>
      ) : null}

      {/* M7.1：点关键词时的进行中/失败提示——以前失败会静默（点了没反应，或跳进未知节点页）。 */}
      {kwOpening !== null ? (
        <p className="mb-4 flex items-center gap-2 text-[13px] text-muted" role="status">
          <Icon name="loader" size={14} className="animate-spin" />
          正在打开「{kwOpening}」…
        </p>
      ) : null}
      {kwError !== null ? (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3.5 py-2 text-[13px] leading-5 text-warning" role="alert">
          <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">这个关键词没打开：{kwError}</span>
          <button type="button" className="shrink-0 rounded px-1 text-muted hover:text-ink" onClick={() => setKwError(null)}>知道了</button>
        </p>
      ) : null}

      {/* 骨架只给「压根没有正文可看」的情况；已有正文时重新生成不铺骨架，
          否则页面上会同时出现上面一片骨架 + 下面已经加载好的正文（m08594） */}
      {shouldShowContentSkeleton({ hasContent: content !== null, contentLoading, streamingLength: streaming.length }) ? (
        <ContentSkeleton />
      ) : null}
      {contentError ? (
        <ErrorState
          description={contentError}
          onRetry={() => void loadContent(true)}
          extra={
            mockMode ? undefined : (
              <Button size="sm" variant="ghost" icon={<Icon name="settings" size={14} />} onClick={() => navigate('/settings')}>
                去设置模型
              </Button>
            )
          }
        />
      ) : null}

      {content !== null || streamingNow ? (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
          <article className="peel-in min-w-0">
            {nodeHeading}

            {/* M13.6 定向直达提示条：跳过小测直接进内容页时如实告诉用户，并保留补测入口（H16）。 */}
            {viaDirect && !directNoticeDismissed ? (
              <div
                className="mb-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border-2 border-teal/30 bg-teal-soft px-3 py-2 text-sm text-ink"
                role="status"
                data-direct-notice
              >
                <Icon name="signpost" size={16} className="shrink-0 text-teal" />
                <span className="min-w-0 flex-1 leading-6">
                  <span className="font-semibold text-teal">定向直达</span>
                  {' · '}你直接选了「{node.label}」，还没做边界诊断。
                </span>
                <Button size="sm" variant="primary" icon={<Icon name="gauge" size={14} />} onClick={goDiagnoseFromDirect}>
                  补一次边界诊断
                </Button>
                <Button size="sm" variant="ghost" icon={<Icon name="x" size={14} />} onClick={() => setDirectNoticeDismissed(true)}>
                  知道了
                </Button>
              </div>
            ) : null}

            {content?.disputed ? (
              <div className="mb-4 mt-3 flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                <Icon name="alert" size={15} /> 此内容存在争议（或属高风险领域），请优先核实来源。
              </div>
            ) : null}

            {/* 辅助理解的例子（m07570）：固定在正文最前面，不让它被模型埋在中段。
                流式阶段先放同款占位卡（m07577）：否则例子在完成瞬间插到最前面，正文整体往下跳、看起来「闪一下」。 */}
            {content?.example !== undefined && !streamingNow ? (
              <ExampleCallout
                example={content.example}
                onTermClick={openTermBrief}
                onKwClick={openKw}
                onTermContextMenu={(key, x, y) => setTermMenu({ x, y, termKey: key })}
                onKwContextMenu={(key, text, x, y) => setKwMenu({ x, y, key, ...(text === undefined ? {} : { text }) })}
              />
            ) : streamingNow ? (
              <ExamplePlaceholder />
            ) : null}

            <MarkdownView
              // 例子由上方 ExampleCallout 单独呈现：正文里模型自己写的「例子/示例」小节要切掉，
              // 否则页面上会出现两个例子（2026-12-09 用户反馈）
              content={stripExampleSection(stripDuplicateHeading(streamingNow ? streaming : content?.markdown ?? '', node.label))}
              onTermClick={openTermBrief}
              onKwClick={openKw}
              onKwBookmark={bookmarkKw}
              onTermContextMenu={(key, x, y) => setTermMenu({ x, y, termKey: key })}
              onKwContextMenu={(key, text, x, y) => setKwMenu({ x, y, key, ...(text === undefined ? {} : { text }) })}
              parentNodeId={nodeId}
              className="mt-4"
            />

            {content !== null ? (<>
            <section id="node-mark" aria-labelledby="node-mark-title" className="mt-6 rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="node-mark-title" className="mr-1 text-sm font-semibold text-ink">读完了，现在怎么看？</h2>
                {MARKS.map(([m, icon, text]) => (
                  <Button
                    key={m}
                    size="sm"
                    variant={currentMark === m ? 'primary' : 'secondary'}
                    icon={<Icon name={icon} size={14} />}
                    onClick={() => mark(m)}
                    aria-pressed={currentMark === m}
                  >
                    {text}
                  </Button>
                ))}
                <Button size="sm" variant="ghost" className="ml-auto" icon={<Icon name="alert" size={14} />} onClick={() => setCorrectionOpen((v) => !v)}>
                  纠错
                </Button>
                <Button size="sm" variant="ghost" icon={<Icon name="refresh" size={14} />} loading={contentLoading} onClick={() => void loadContent(true)} title="忽略缓存重新生成（会烧 token）">
                  重新生成
                </Button>
              </div>
              {markNotice ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-sunken px-3 py-2 text-[13px] text-ink-soft" role="status">
                  <span className="min-w-0 flex-1">{markNotice.message}</span>
                  {markNotice.undo ? <Button size="sm" variant="secondary" onClick={markNotice.undo}>撤销</Button> : null}
                  {!markNotice.undo ? <button type="button" className="rounded px-1 text-xs text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => setMarkNotice(null)}>知道了</button> : null}
                </div>
              ) : null}
              {lastQuizEvidence?.delta?.mastery ? (
                <p className="mt-2 text-xs text-muted">此前测验：{MASTERY_LABEL[lastQuizEvidence.delta.mastery]}（历史记录仍在，不会被新判断删除）</p>
              ) : null}
              {correctionOpen ? (
                <div className="mt-3 rounded-md border border-line bg-paper p-3">
                  <textarea
                    className="min-h-20 w-full rounded-md border border-line bg-surface p-2.5 text-sm text-ink focus:border-accent-line focus:outline-none"
                    placeholder="例如：第三段的定义写反了…"
                    value={correctionText}
                    onChange={(e) => setCorrectionText(e.target.value)}
                    aria-label="纠错内容"
                  />
                  <div className="mt-2 flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setCorrectionOpen(false)}>取消</Button>
                    <Button size="sm" variant="primary" disabled={correctionText.trim().length === 0} onClick={() => void submitCorrection()}>提交并重生成</Button>
                  </div>
                </div>
              ) : null}
            </section>
            <section className="mt-8 border-t border-line pt-5">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink"><Icon name="book" size={15} className="text-muted" />来源</h2>
              {content.sources.length === 0 ? (
                <p className="text-sm text-muted">暂无来源</p>
              ) : (
                <ul className="space-y-2">
                  {content.sources.map((s, i) => (
                    <li key={i} className="flex items-center gap-2 text-sm text-ink-soft">
                      <Badge tone="outline">{s.type}</Badge>
                      <span className="min-w-0 flex-1 truncate">{s.title}</span>
                      <span className="text-xs text-muted">未核实</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            </>) : null}
          </article>

          <aside className="min-w-0">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">继续探索</h2>
              <div className="flex items-center gap-1">
                {batchHistory.length > 0 ? (
                  <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={14} />} onClick={showPreviousBatch} disabled={candidatesLoading} title="回到上一批候选">
                    看回上一批
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" icon={<Icon name="refresh" size={14} />} onClick={refreshCandidates} loading={candidatesLoading} title="整批换（R）">
                  刷新 <kbd className="ml-1 rounded border border-line px-1 text-[10px] text-muted">R</kbd>
                </Button>
              </div>
            </div>
            {candidatesLoading && batch === null ? (
              <div className="space-y-3">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-[72px] animate-pulse-soft rounded-lg bg-sunken" />)}</div>
            ) : candidatesError ? (
              <ErrorState description={candidatesError} onRetry={refreshCandidates} />
            ) : items.length === 0 ? (
              <EmptyState icon="compass" title="这批没刷出合适的候选" action={<Button size="sm" variant="secondary" onClick={refreshCandidates}>刷新</Button>} />
            ) : (
              <div key={batch?.id ?? 'none'} className="kn-crossfade space-y-3">
                {items.map((item, i) => {
                  const meta = RELATION_META[item.relation];
                  const saved = isBookmarked(bookmarks, item.canonicalKey);
                  return (
                    // 外层是 div 而不是 button：里面要放两个真按钮（进去学 / 先收藏），
                    // button 套 button 是非法 HTML，也会让键盘与读屏只认得到一个动作。
                    <div
                      key={item.canonicalKey}
                      className="group chip-quest flex w-full items-start gap-2 rounded-xl border border-line bg-surface p-4 pressable hover:border-accent-line hover:bg-accent-soft/40 hover:shadow-card"
                    >
                      <button
                        type="button"
                        disabled={opening !== null}
                        onClick={() => void openCandidate(item)}
                        className="flex min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-wait"
                      >
                        <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line bg-sunken font-mono text-xs font-bold text-muted group-hover:border-accent group-hover:bg-accent group-hover:text-on-solid">
                          {opening === item.canonicalKey ? <Icon name="loader" size={12} className="animate-spin" /> : i + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <Icon name={meta.icon} size={14} className="text-accent" />
                            <span className="truncate text-sm font-medium text-ink">{item.label}</span>
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                            <span className="truncate">{item.reason}</span>
                            {item.difficulty !== undefined ? (
                              <span className="ml-auto inline-flex shrink-0 items-center gap-1" title={'这个候选的难度：' + DIFFICULTY_META[item.difficulty].label + '（' + item.difficulty + '/5）· ' + DIFFICULTY_META[item.difficulty].hint}>
                                <DifficultyMeter level={item.difficulty} size="xs" />
                                <span className="text-[10px]">{DIFFICULTY_META[item.difficulty].label}</span>
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <Badge tone={item.relation === 'subtopic' ? 'accent' : item.relation === 'application' ? 'success' : item.relation === 'confusable' ? 'warning' : 'outline'}>{meta.label}</Badge>
                      </button>
                      <button
                        type="button"
                        onClick={() => bookmarkCandidate(item)}
                        aria-pressed={saved}
                        data-bookmarked={saved ? '1' : '0'}
                        aria-label={(saved ? '取消收藏候选 ' : '把候选收进书签：') + item.label}
                        title={saved ? '已在书签里（点一下取消）' : '先存起来，稍后再学（Shift+' + (i + 1) + '）——不建节点、不烧 token'}
                        className={[
                          'pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2',
                          saved
                            ? 'border-teal bg-teal text-on-solid'
                            : 'border-line bg-sunken text-muted hover:border-teal/60 hover:bg-teal-soft hover:text-teal',
                        ].join(' ')}
                      >
                        <Icon name={saved ? 'bookmark-check' : 'bookmark-plus'} size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {candidateNote ? <p className="mt-3 rounded-md bg-sunken px-2.5 py-2 text-[11px] leading-5 text-muted">{candidateNote}</p> : null}
          </aside>
        </div>
      ) : null}

      {termMenu !== null ? (
        <ContextMenu
          x={termMenu.x}
          y={termMenu.y}
          onClose={() => setTermMenu(null)}
          items={[
            {
              id: 'brief',
              label: '看简介',
              icon: 'book',
              onSelect: () => openTermBrief(termMenu.termKey),
            },
            { id: 'detail', label: '悬浮详细', icon: 'layers', onSelect: () => openTermWindow(termMenu.termKey) },
            {
              id: 'open',
              label: '在新页打开',
              icon: 'external',
              onSelect: () => {
                openTermDetail(termMenu.termKey, termMenu.termKey, node.id);
                navigate('/term/' + encodeURIComponent(termMenu.termKey) + '?node=' + encodeURIComponent(node.id));
              },
            },
            {
              id: 'bookmark',
              label: isBookmarked(bookmarks, termMenu.termKey) ? '取消收藏' : '收藏',
              icon: 'bookmark-plus',
              onSelect: () => {
                const result = toggleKeywordBookmark(termMenu.termKey, termMenu.termKey);
                setBookmarkNote(result.added ? '已收藏「' + termMenu.termKey + '」' : '已取消收藏「' + termMenu.termKey + '」');
              },
            },
            { id: 'copy', label: '复制术语', icon: 'copy', onSelect: () => { void copyLabel(termMenu.termKey, '术语'); } },
          ]}
        />
      ) : null}
      {kwMenu !== null ? (
        <ContextMenu
          x={kwMenu.x}
          y={kwMenu.y}
          onClose={() => setKwMenu(null)}
          items={[
            { id: 'preview', label: '悬浮详细', icon: 'layers', onSelect: () => { void openKwWindow(kwMenu.key, kwMenu.text); } },
            { id: 'open', label: '进入学习', icon: 'chevron-right', onSelect: () => { void openKw(kwMenu.key, kwMenu.text); } },
            {
              id: 'bookmark',
              label: isBookmarked(bookmarks, kwMenu.key) ? '取消收藏' : '收藏',
              icon: 'bookmark-plus',
              onSelect: () => {
                const result = toggleKeywordBookmark(kwMenu.key, kwMenu.text);
                setBookmarkNote(result.added ? '已收藏「' + (kwMenu.text ?? kwMenu.key) + '」' : '已取消收藏「' + (kwMenu.text ?? kwMenu.key) + '」');
              },
            },
            { id: 'copy', label: '复制关键词', icon: 'copy', onSelect: () => { void copyLabel(kwMenu.text ?? kwMenu.key, '关键词'); } },
          ]}
        />
      ) : null}
      {details.map((item) => (
        <FloatingDetailWindow
          key={item.key}
          spec={item.spec}
          stackIndex={details.indexOf(item)}
          onClose={() => closeDetail(item.key)}
          onOpenPage={(spec) => {
            if (spec.kind === 'term') {
              openTermDetail(spec.termKey, spec.termKey, node.id);
              navigate('/term/' + encodeURIComponent(spec.termKey) + '?node=' + encodeURIComponent(node.id));
            } else {
              openNodeContent(spec.nodeId);
              navigate('/node/' + encodeURIComponent(spec.nodeId));
            }
          }}
          onOpenTerm={(key, context) => openDetail({ kind: 'term', termKey: key, label: key, context, tab: 'brief' })}
          onOpenConcept={(_canonicalKey, label) => { void resolveConceptNodeWithAliases({ label, granularity: 2 }).then((result) => openDetail({ kind: 'concept', nodeId: result.nodeId, label })); }}
        />
      ))}
      <GenealogyDrawer open={drawer} onClose={() => setDrawer(false)} nodeId={node.id} />
    </div>
  );
}

function PageTopBar({
  onBack, crumbs, onCrumb, currentNodeLabel, onTree, onDrawer, onBookmarks, bookmarkCount,
}: {
  /* 面包屑按栈项跳转：先截栈再导航（m07333，见 useTrailNavigate），不能整页刷新 */
  onBack: () => void;
  crumbs: Array<{ label: string; entry: ViewStackEntry }>;
  onCrumb?: (entry: ViewStackEntry) => void;
  currentNodeLabel: string;
  onTree: () => void;
  onDrawer: () => void;
  onBookmarks: () => void;
  bookmarkCount: number;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
      <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={onBack}>回退</Button>
      <nav className="flex min-w-0 flex-wrap items-center gap-1 text-muted" aria-label="面包屑">
        {crumbs.slice(0, -1).map((crumb, i) => (
          <span key={crumb.entry.viewId + i} className="flex items-center gap-1">
            <button
              type="button"
              className="max-w-40 truncate rounded px-1 hover:text-accent"
              onClick={() => (onCrumb === undefined ? undefined : onCrumb(crumb.entry))}
            >
              {crumb.label}
            </button>
            <Icon name="chevron-right" size={13} className="text-line-strong" />
          </span>
        ))}
        <span className="truncate px-1 font-medium text-ink">{currentNodeLabel}</span>
      </nav>
      <div className="ml-auto flex items-center gap-2">
        <Button size="sm" variant="ghost" icon={<Icon name="network" size={15} />} onClick={onDrawer}>谱系</Button>
        <Button size="sm" variant="ghost" icon={<Icon name="network" size={15} />} onClick={onTree}>知识树</Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="bookmark-plus" size={15} />}
          onClick={onBookmarks}
          title="想学清单：钻下去之前先存起来，学完一个再回到收藏那一页挑剩下的"
          aria-label={'书签，待学 ' + bookmarkCount + ' 条'}
        >
          书签
          {bookmarkCount > 0 ? (
            <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-teal px-1 text-[10px] font-bold leading-none text-on-solid">
              {bookmarkCount}
            </span>
          ) : null}
        </Button>
      </div>
    </div>
  );
}
