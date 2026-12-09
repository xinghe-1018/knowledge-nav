import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { backStackOf, truncateToEntry } from '@/services/viewNavigator';
import type { ViewStackEntry, ViewType } from '@/types';

/**
 * 路由 ↔ 视图栈桥接（OUTLINE §6.3 / H6 / H14）。
 *
 * 职责边界：
 * - viewStore 仍是视图栈唯一写入面；本文件只根据 URL 变化补齐/收敛栈（浏览器前进后退、深链）；
 * - 绝不触碰 cognitionStore 的写入接口（只读节点 label 用于生成路由）。
 *
 * 为什么需要它：§6.3 规定「回退只退视图」，而浏览器地址栏是另一套历史记录。
 * 若两套状态各走各的，就会出现「地址回到节点 A、面包屑还显示节点 B」的分裂。
 */

export interface RouteView {
  type: ViewType;
  nodeId?: string;
  termKey?: string;
}

const NODE_PREFIX = '/node/';
const TERM_PREFIX = '/term/';

/** URL → 应处于栈顶的视图；返回 null 表示该路由不参与视图栈（设置页 / 404）。 */
export function routeViewOf(pathname: string): RouteView | null {
  if (pathname === '/' || pathname === '/entry') return { type: 'entry' };
  if (pathname === '/onboarding') return { type: 'onboarding' };
  if (pathname === '/quiz') return { type: 'quiz' };
  if (pathname === '/tree') return { type: 'tree' };
  if (pathname.startsWith(NODE_PREFIX)) {
    const nodeId = decodeURIComponent(pathname.slice(NODE_PREFIX.length));
    return nodeId.length === 0 ? null : { type: 'node-content', nodeId };
  }
  if (pathname.startsWith(TERM_PREFIX)) {
    const termKey = decodeURIComponent(pathname.slice(TERM_PREFIX.length));
    return termKey.length === 0 ? null : { type: 'term-detail', termKey };
  }
  return null;
}

function sameView(entry: ViewStackEntry, view: RouteView): boolean {
  if (entry.type !== view.type) return false;
  if (view.type === 'node-content') return entry.nodeId === view.nodeId;
  if (view.type === 'term-detail') return entry.termKey === view.termKey;
  return true;
}

/**
 * 类型不认识的栈项 → 路由（m07333）。
 *
 * 历史数据（旧版本写进 viewStack 的、手工导入的）可能带着本版本已不认识的 type，
 * 但 nodeId / termKey 仍然有效。此时按内容推断路由，绝不能因为「类型没见过」就
 * 把用户丢回入口 —— 实测复发路径：面包屑显示「机器学习」（label 取自 nodeId），
 * 点下去 routeForEntry 走 default → /entry。
 */
function routeOfUnknownEntry(entry: ViewStackEntry): string {
  const termKey = entry.termKey ?? '';
  if (termKey.length > 0) return TERM_PREFIX + encodeURIComponent(termKey);
  const nodeId = entry.nodeId ?? '';
  if (nodeId.length > 0) return NODE_PREFIX + encodeURIComponent(nodeId);
  return '/entry';
}

/** 视图栈项 → 路由（回退时导航用）。quiz 的方向取自节点 label，已结束会话带 session 以便恢复报告。 */
export function routeForEntry(entry: ViewStackEntry): string {
  const cognition = useCognitionStore.getState();
  switch (entry.type) {
    case 'entry':
      return '/entry';
    case 'onboarding':
      return '/onboarding';
    case 'tree':
      return '/tree';
    case 'quiz': {
      const params = new URLSearchParams();
      const label = entry.nodeId === undefined ? undefined : cognition.nodes[entry.nodeId]?.label;
      params.set('direction', label ?? '');
      const session = entry.quizSessionId === undefined ? undefined : cognition.quizSessions[entry.quizSessionId];
      params.set('entry', session?.entryPath ?? 'direct');
      if (entry.quizSessionId !== undefined) params.set('session', entry.quizSessionId);
      return '/quiz?' + params.toString();
    }
    case 'node-content':
      return entry.nodeId === undefined || entry.nodeId.length === 0 ? routeOfUnknownEntry(entry) : NODE_PREFIX + encodeURIComponent(entry.nodeId);
    case 'term-detail': {
      const base = TERM_PREFIX + encodeURIComponent(entry.termKey ?? '');
      return entry.nodeId === undefined ? base : base + '?node=' + encodeURIComponent(entry.nodeId);
    }
    default:
      return routeOfUnknownEntry(entry);
  }
}

/**
 * 地址变化 → 收敛视图栈：
 * 1) 栈顶已匹配 → 什么都不做（页面自己压过的带 batchId / nodeId 的条目不会被覆盖）；
 * 2) 目标视图在栈内更深处 → 截断到该层（浏览器后退等价于回退视图，但不动任何学习记录）；
 * 3) 不在栈内 → 压栈（深链、顶部导航跳转、标记内链接等）。
 */
export function useViewStackSync(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    const view = routeViewOf(pathname);
    if (view === null) return;
    const { stack } = useViewStore.getState();
    const top = stack[stack.length - 1];
    if (top !== undefined && sameView(top, view)) return;

    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (sameView(stack[index], view)) {
        useViewStore.getState().hydrateStack(stack.slice(0, index + 1));
        return;
      }
    }
    useViewStore.getState().pushView(view);
  }, [pathname]);
}

/**
 * 应用内回退（H6）：只退视图并导航到新的栈顶。
 *
 * 知识树是中转站不是路径上的一站（m07198）：回退时跳过它，直接回到「上一个知识点」；
 * 如果当前视图就是直接从树点进来的（跳过后栈空），回退到该节点所属的父知识点，
 * 没有父节点（如学科根）才回入口。整个过程只动 viewStore，绝不改学习记录（H6）。
 *
 * 使用 replace 导航，避免「回退」继续在浏览器历史里堆新条目（否则后退键与栈深会越走越远）。
 */
/** 当前视图所属的父知识点（只读 cognitionStore；用于「回退回到它所属的知识点」，m07198）。 */
function parentNodeOf(entry: ViewStackEntry | undefined) {
  if (entry === undefined || entry.type !== 'node-content' || entry.nodeId === undefined) return undefined;
  const nodes = useCognitionStore.getState().nodes;
  const node = nodes[entry.nodeId];
  const parentId = node === undefined ? undefined : node.parentIds[0];
  return parentId === undefined ? undefined : nodes[parentId];
}

export function useAppBack(): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    const store = useViewStore.getState();
    const { stack } = store;
    const currentEntry = stack[stack.length - 1];

    /** 父知识点兜底：把栈清成 [父节点]，再导航过去（只动视图，不改任何学习记录）。 */
    const goParent = (): boolean => {
      const parent = parentNodeOf(currentEntry);
      if (parent === undefined) return false;
      store.hydrateStack([]);
      useViewStore.getState().pushView({ type: 'node-content', nodeId: parent.id });
      navigate(NODE_PREFIX + encodeURIComponent(parent.id), { replace: true });
      return true;
    };

    if (stack.length <= 1) {
      // 深链/硬刷新后栈只有当前节点：回退也回它所属的父知识点，而不是直接丢回入口
      if (goParent()) return;
      navigate('/entry', { replace: true });
      return;
    }
    const { stack: nextStack, target, skippedTransit } = backStackOf(stack);
    store.hydrateStack(nextStack);

    // 当前视图经知识树进来时，上一站若只是入口/测量/自述这类过程视图，就不回那里，
    // 改为回到该节点所属的父知识点（m07198）；上一站本身是知识点/术语则照常回退。
    const targetIsStep = target !== undefined && target.type !== 'entry' && target.type !== 'onboarding' && target.type !== 'quiz';
    if (target !== undefined && (!skippedTransit || targetIsStep)) {
      navigate(routeForEntry(target), { replace: true });
      return;
    }

    const parentPushed = goParent();
    if (!parentPushed) navigate(target === undefined ? '/entry' : routeForEntry(target), { replace: true });
  }, [navigate]);
}

/**
 * 面包屑跳转（m07333）：先把视图栈截到该站，再导航过去。
 *
 * 为什么不能只 navigate：面包屑的 route 由栈项算出来，如果类型不认识/站点已不在栈里，
 * 光靠路由同步会退化成「压一个新栈项」或落到兜底入口。先按 viewId 截断栈，
 * 保证「点哪一站就到哪一站，且栈深与面包屑一致」；用 replace 避免浏览历史越堆越长。
 */
export function useTrailNavigate(): (entry: ViewStackEntry) => void {
  const navigate = useNavigate();
  return useCallback(
    (entry: ViewStackEntry) => {
      truncateToEntry(entry.viewId);
      navigate(routeForEntry(entry), { replace: true });
    },
    [navigate],
  );
}

/** 是否可回退（用于按钮禁用态）。 */
export function canGoBackView(): boolean {
  return useViewStore.getState().stack.length > 1;
}
