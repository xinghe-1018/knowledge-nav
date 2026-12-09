/**
 * 视图栈导航（OUTLINE §6.3 + AGENTS 铁律 2 / H6，M2）。
 *
 * 唯一写入面是 viewStore：本文件只压栈 / 回退 / 改栈顶记录，对 cognitionStore 只做只读查询
 * （面包屑取节点 label）。因此回退绝不会回滚学习记录、证据、访问计数（H6）。
 *
 * 规则表（§6.3）：
 * - 点候选 / 内容内 [[kw]] → 内容页：压栈，记录 batchId；
 * - 术语简介弹窗：不压栈（overlay，Esc/外点关闭，见组件层）；弹窗「详细」→ 术语详细页：压栈（H9）；
 * - 知识树点任意节点 → 内容页：压栈，不清栈（H14）；
 * - 进入测量 → 压栈 quiz（回退 = 放弃测量，由页面弹确认）；
 * - 刷新候选批：只替换栈顶 entry 的 batchId，不压栈（§6.3）；
 * - 标记理解 / 开侧抽屉 / 滚动：不压栈，滚动位置只记在栈顶 entry。
 */
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import type { EntryPath, ViewStackEntry, ViewType } from '@/types';

/** 面包屑最多显示级数（OUTLINE §6.3 / §9.4「最近 4 级」）。 */
export const BREADCRUMB_LIMIT = 4;

/** 无节点可用时的面包屑文案（§6.3：label 取节点 label，无节点用类型中文名）。 */
const VIEW_TYPE_LABELS: Record<ViewType, string> = {
  entry: '入口',
  onboarding: '自述确认',
  quiz: '小测',
  'node-content': '内容',
  'term-detail': '术语详细',
  tree: '知识树',
};

/**
 * 类型中文名兜底（m07333）：历史数据里可能出现本版本不认识的 type，
 * 直接索引会拿到 undefined 渲染成空按钮；未知类型统一叫「节点」。
 */
export function viewTypeLabel(type: ViewType): string {
  return (VIEW_TYPE_LABELS as Partial<Record<string, string>>)[type as string] ?? '节点';
}

function push(entry: Omit<ViewStackEntry, 'viewId' | 'enteredAt'>): ViewStackEntry {
  return useViewStore.getState().pushView(entry);
}

function currentEntry(): ViewStackEntry | undefined {
  const { stack } = useViewStore.getState();
  return stack[stack.length - 1];
}

/**
 * 最近一个「真正的站」在栈里的下标：跳过知识树这类中转视图（m07198 口径）。
 *
 * 去重时不能只看栈顶 —— 栈顶可能是 tree 中转（A → 知识树 → A 不该多出一级，
 * 见用户 m08184/m08186：面包屑出现「下一词预测 › … › 下一词预测 › 下一词预测」）。
 */
function lastStationIndex(stack: ViewStackEntry[]): number {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i]!;
    if (!isTransitEntry(entry)) return i;
  }
  return -1;
}

function stationTop(): ViewStackEntry | undefined {
  const { stack } = useViewStore.getState();
  const index = lastStationIndex(stack);
  return index < 0 ? undefined : stack[index];
}

/**
 * 打开节点内容页（H7 / §6.3）：压入 node-content，可带当前查看的候选批次。
 *
 * 同站不重压（m08186）：目标就是「上一次所在的知识点」时（正文里点到自己的 [[kw]]、
 * 从知识树点回刚才那个节点），不新增一级栈项，只回到那一站并把 batchId 更新为最新批次；
 * 夹在中间的中转视图（知识树）一并收掉。这样面包屑不会出现相邻重复，
 * 回退仍然回到「更早那一站」（A→B→A 这种真实往返照旧保留两级 A，不当作重复）。
 */
export function openNodeContent(nodeId: string, opts: { batchId?: string } = {}): ViewStackEntry {
  if (nodeId.length === 0) throw new Error('打开内容页失败：nodeId 不能为空');
  const { stack } = useViewStore.getState();
  const stationIndex = lastStationIndex(stack);
  const station = stationIndex < 0 ? undefined : stack[stationIndex];
  if (station !== undefined && station.type === 'node-content' && station.nodeId === nodeId) {
    if (stationIndex !== stack.length - 1) {
      useViewStore.getState().hydrateStack(stack.slice(0, stationIndex + 1));
    }
    if (opts.batchId !== undefined) useViewStore.getState().updateTopBatch(opts.batchId);
    const current = useViewStore.getState().stack;
    return current[current.length - 1]!;
  }
  return push({
    type: 'node-content',
    nodeId,
    ...(opts.batchId === undefined ? {} : { batchId: opts.batchId }),
  });
}

/**
 * 打开术语详细页（H9 / §6.3）：压入 term-detail（简介弹窗本身不压栈，只有「详细」压）。
 * label 仅做必填校验 —— ViewStackEntry schema（OUTLINE §5）没有 label 字段，
 * 面包屑统一走「节点 label → 类型中文名」兜底，不在此另存一份 label 以免与节点改名脱节。
 */
export function openTermDetail(termKey: string, label: string, nodeId?: string): ViewStackEntry {
  if (termKey.trim().length === 0) throw new Error('打开术语详细页失败：termKey 不能为空');
  if (label.trim().length === 0) {
    throw new Error('打开术语详细页失败：术语名为空（termKey=' + termKey + '）');
  }
  // 同站不重压（m08186）：术语页里点到自己的术语标记，不该再多一级面包屑
  const station = stationTop();
  if (station !== undefined && station.type === 'term-detail' && station.termKey === termKey) {
    const { stack } = useViewStore.getState();
    const stationIndex = lastStationIndex(stack);
    if (stationIndex !== stack.length - 1) {
      useViewStore.getState().hydrateStack(stack.slice(0, stationIndex + 1));
    }
    const current = useViewStore.getState().stack;
    return current[current.length - 1]!;
  }
  return push({
    type: 'term-detail',
    termKey,
    ...(nodeId === undefined ? {} : { nodeId }),
  });
}

/** 打开知识树（H14）：压栈但不清栈，从树进入任意节点后仍可沿原路径回退。 */
export function openTree(): ViewStackEntry {
  const top = currentEntry();
  // 同站不重压（m08186）：已经在知识树上再点「知识树」不再叠一层
  if (top !== undefined && top.type === 'tree') return top;
  return push({ type: 'tree' });
}

/**
 * 进入测量流程（§6.3）：压入 quiz，nodeId = 基准方向节点。
 * entryPath 只做入口合法性校验（self-report / direct，H1 双入口）；
 * ViewStackEntry schema 无 entryPath 字段，页面按路由 query 保存（/quiz?entry=…），
 * 因此这里不把它写进栈项 —— 否则导出时被 zod 剥掉、看起来像丢了数据。
 */
export function pushQuiz(directionNodeId: string, entryPath: EntryPath): ViewStackEntry {
  if (entryPath !== 'self-report' && entryPath !== 'direct') {
    throw new Error('进入小测失败：未知入口类型（' + String(entryPath) + '）');
  }
  if (directionNodeId.length === 0) throw new Error('进入小测失败：方向节点不能为空');
  return push({ type: 'quiz', nodeId: directionNodeId });
}

/**
 * 把视图栈截断到某一站（含该站），用于面包屑跳转（m07333）。
 * 按 viewId 定位；找不到时 no-op 并返回 false，由调用方照常导航（不阻断跳转）。
 */
export function truncateToEntry(viewId: string): boolean {
  const { stack } = useViewStore.getState();
  const index = stack.findIndex((entry) => entry.viewId === viewId);
  if (index < 0) return false;
  useViewStore.getState().hydrateStack(stack.slice(0, index + 1));
  return true;
}

/** 回退一层（H6）：只动 viewStore；栈内只剩根视图时返回 undefined（不回退到空白）。 */
export function goBack(): ViewStackEntry | undefined {
  return useViewStore.getState().popView();
}

/** 是否可回退（根视图时不可）。 */
export function canGoBack(): boolean {
  return useViewStore.getState().stack.length > 1;
}

/**
 * 刷新候选批（H5 的视图侧动作）：只替换栈顶 node-content 的 batchId，**不新增栈项**（§6.3）。
 * 栈顶不是内容页（术语页 / 知识树 / 小测 / 空栈）时 no-op —— 刷新按钮只存在于内容页，
 * 其他类型进来说明调用方用错了；静默忽略可以避免「刷新把栈搞乱」这种更难查的 bug。
 */
export function refreshBatch(batchId: string): void {
  const top = currentEntry();
  if (top === undefined || top.type !== 'node-content') return;
  useViewStore.getState().updateTopBatch(batchId);
}

/** 记录栈顶视图的滚动位置（回退恢复现场用，§6.3）；负数按 0 处理（schema scrollTop ≥ 0）。 */
export function saveScrollTop(scrollTop: number): void {
  const top = currentEntry();
  if (top === undefined) return;
  useViewStore.getState().setScrollTop(Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0);
}

/**
 * 中转视图：知识树可以从任何节点进、也可以从树进任何节点（H14），
 * 但它不是学习路径上的一站 —— 面包屑不显示它、回退也跳过它（用户 m07198：
 * 从「机器学习」绕到知识树再进「强化学习」，回退应当回到「机器学习」，而不是回到树）。
 */
export function isTransitEntry(entry: ViewStackEntry): boolean {
  return entry.type === 'tree';
}

const KNOWN_VIEW_TYPES = new Set<string>(['entry', 'onboarding', 'quiz', 'tree', 'node-content', 'term-detail']);

/**
 * 旧栈项归一化（m07333）：历史数据可能带着本版本已不认识的 type。
 *
 * 恢复视图栈时先按内容把类型补回来（nodeId → node-content、termKey → term-detail），
 * 实在没有线索的条目丢弃（否则会渲染成一个点了没反应的死站）。
 * 不在这里做字段裁剪：已知类型原样返回，避免丢 batchId / scrollTop 等现场。
 */
export function normalizeViewEntry(entry: ViewStackEntry): ViewStackEntry | null {
  if (KNOWN_VIEW_TYPES.has(entry.type as string)) return entry;
  // 先判 termKey：术语页的栈项也会带 nodeId（来源节点），它本质是术语站而不是知识点站
  if (entry.termKey !== undefined && entry.termKey.length > 0) {
    return { ...entry, type: 'term-detail' };
  }
  if (entry.nodeId !== undefined && entry.nodeId.length > 0) {
    return { ...entry, type: 'node-content' };
  }
  return null;
}

/** 面包屑用的栈项：先剔掉中转视图，再取最近 limit 级。 */
export function trailEntries(stack: ViewStackEntry[], limit: number = BREADCRUMB_LIMIT): ViewStackEntry[] {
  return stack.filter((entry) => !isTransitEntry(entry)).slice(-limit);
}

/**
 * 回退目标（纯函数）：去掉当前视图，并跳过紧邻的中转视图（知识树）。
 *
 * 返回 skippedTransit 表示「当前视图确实是经知识树进来的」，调用方可以据此在
 * 上一站只是入口/测量/自述这类过程视图时，改用「所属父知识点」兜底（m07198）。
 * 返回的新栈可能为空 —— 说明当前是直接从知识树点进来的，同样交给父知识点兜底。
 */
export function backStackOf(stack: ViewStackEntry[]): { stack: ViewStackEntry[]; target?: ViewStackEntry; skippedTransit: boolean } {
  if (stack.length <= 1) return { stack: [], skippedTransit: false };
  let next = stack.slice(0, -1);
  let skippedTransit = false;
  while (next.length > 0 && isTransitEntry(next[next.length - 1]!)) {
    next = next.slice(0, -1);
    skippedTransit = true;
  }
  const target = next[next.length - 1];
  return target === undefined ? { stack: next, skippedTransit } : { stack: next, target, skippedTransit };
}

/**
 * 面包屑（§6.3 / §9.4）：取栈内最近 4 级（不含知识树等中转视图），按「旧 → 新」返回。
 * label = 该 entry 的节点 label；节点缺失或无 nodeId 时退回类型中文名。
 */
export function breadcrumbTrail(): Array<{ viewId: string; label: string; type: ViewStackEntry['type'] }> {
  const nodes = useCognitionStore.getState().nodes;
  return trailEntries(useViewStore.getState().stack).map((entry) => {
    const nodeLabel = entry.nodeId === undefined ? undefined : nodes[entry.nodeId]?.label;
    return {
      viewId: entry.viewId,
      type: entry.type,
      label: nodeLabel ?? viewTypeLabel(entry.type),
    };
  });
}
