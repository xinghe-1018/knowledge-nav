/**
 * 想学书签的采集与导航（2026-12-11 用户 m09891）。
 *
 * 用户的原话是两件事：
 * ①「突然出现多个想学的知识，只能进入其中一个」→ 候选卡 / 正文关键词都能先存起来，不必立刻点进去；
 * ②「学完其中一个之后，想要回到最开始的位置找其他的」→ 每条书签都记下**收藏时那一页**，
 *    「回到收藏处」把视图栈精确截回那一页（连当时的候选批次一起），于是剩下的候选还在原地等着。
 *
 * 边界（AGENTS.md 铁律）：
 * - H4 懒生成：收藏候选/关键词**不建节点**；只有「开始学」才落点（候选来源优先走 openCandidatePage，
 *   这样父子关系与边类型和直接点候选完全一致，不会在知识树里留下孤根）。
 * - H6 视图与认知分离：returnToOrigin 只动 viewStore（truncateToEntry / openNodeContent），
 *   绝不回滚学习记录、证据或访问计数。
 */
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { useBookmarkStore, type BookmarkInput, type BookmarkToggleResult } from '@/stores/bookmarkStore';
import { openCandidatePage } from '@/services/candidateSelection';
import { linkChildToParent } from '@/services/hierarchy';
import { resolveOrCreateConceptNode } from '@/services/measurement';
import { isTransitEntry, openNodeContent, truncateToEntry } from '@/services/viewNavigator';
import { routeForEntry } from '@/lib/appNav';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { Bookmark, BookmarkSource, CandidateBatch, CandidateItem, ConceptNode } from '@/types';

/** 收藏时那一页的现场快照（只存 id，不存整栈：栈项会随回退/截断变化，存整栈反而会过期）。 */
export interface BookmarkOrigin {
  originNodeId?: string;
  originViewId?: string;
  originBatchId?: string;
}

/**
 * 采集「你现在在哪一页」。
 *
 * 栈顶可能是知识树这类中转视图（H14：树可以从任何节点进），所以要往下找到真正的上一站；
 * batchId 只在「该批次确实属于这一页」时才记——否则回到来源会把别的节点的候选摆上来。
 */
export function captureOrigin(): BookmarkOrigin {
  const { stack } = useViewStore.getState();
  const batches = useCognitionStore.getState().batches;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i]!;
    if (isTransitEntry(entry)) continue;
    if (entry.type !== 'node-content' || entry.nodeId === undefined) {
      // 入口 / 自述 / 测量 / 术语页：记 viewId 就能精确回到那一页，但没有「来源知识点」
      return {
        originViewId: entry.viewId,
        ...(entry.nodeId === undefined ? {} : { originNodeId: entry.nodeId }),
      };
    }
    const batch = entry.batchId === undefined ? undefined : batches[entry.batchId];
    const batchBelongsHere = batch !== undefined && batch.parentNodeId === entry.nodeId;
    return {
      originNodeId: entry.nodeId,
      originViewId: entry.viewId,
      ...(batchBelongsHere && entry.batchId !== undefined ? { originBatchId: entry.batchId } : {}),
    };
  }
  return {};
}

/** 候选卡上的「稍后学」：不建节点，只把候选信息 + 收藏位置存下来。 */
export function toggleCandidateBookmark(batch: CandidateBatch, item: CandidateItem): BookmarkToggleResult {
  const origin = captureOrigin();
  const input: BookmarkInput = {
    canonicalKey: item.canonicalKey,
    label: item.label,
    source: 'candidate',
    ...origin,
    // 收藏位置兜底：栈里还没有这一页（深链/硬刷新）时，用批次自己的父节点
    originNodeId: origin.originNodeId ?? batch.parentNodeId,
    originBatchId: batch.id,
    reason: item.reason,
    relation: item.relation,
    direction: item.direction,
    ...(item.difficulty === undefined ? {} : { difficulty: item.difficulty }),
    ...(item.nodeId === undefined ? {} : { nodeId: item.nodeId }),
  };
  return useBookmarkStore.getState().toggle(input);
}

/** 正文 [[kw]] 胶囊上的「稍后学」：同样不建节点（H4）。 */
export function toggleKeywordBookmark(canonicalKey: string, displayText?: string): BookmarkToggleResult {
  const key = canonicalKeyOf(canonicalKey);
  return useBookmarkStore.getState().toggle({
    canonicalKey: key,
    label: displayText ?? canonicalKey,
    source: 'keyword',
    ...captureOrigin(),
  });
}

/** 标题旁「收藏这个知识点」：节点已存在，直接记 nodeId。 */
export function toggleNodeBookmark(node: ConceptNode): BookmarkToggleResult {
  const origin = captureOrigin();
  return useBookmarkStore.getState().toggle({
    canonicalKey: node.canonicalKey,
    label: node.label,
    source: 'node',
    nodeId: node.id,
    ...origin,
    // 在树里/深链收藏时栈顶未必是这一页，来源就记它自己（回到收藏处 = 回到这个节点）
    originNodeId: origin.originNodeId ?? node.id,
  });
}

/**
 * 从书签「开始学」：懒落点 → 压视图栈 → 返回 nodeId（调用方负责 navigate）。
 *
 * 落点顺序与点候选完全一致，保证知识树里的父子关系不会因为「从书签进」而断掉：
 * 1) 书签已带 nodeId / 同 canonicalKey 的节点已存在 → 直接打开；
 * 2) 候选来源且原批次还在 → openCandidatePage（建壳节点 + 按 relation 连边 + 挂 parentIds）；
 * 3) 其余（关键词 / 批次已刷新掉）→ 建壳节点并挂到「收藏时那一页」下面。
 */
export async function openBookmarkTarget(bookmark: Bookmark): Promise<string> {
  const cognition = useCognitionStore.getState();
  const byId = bookmark.nodeId !== undefined ? cognition.nodes[bookmark.nodeId] : undefined;
  const existing = byId ?? Object.values(cognition.nodes).find((node) => node.canonicalKey === bookmark.canonicalKey);
  if (existing !== undefined) {
    useBookmarkStore.getState().attachNode(bookmark.canonicalKey, existing.id);
    openNodeContent(existing.id);
    return existing.id;
  }

  if (bookmark.source === 'candidate' && bookmark.originBatchId !== undefined) {
    const batch = useCognitionStore.getState().batches[bookmark.originBatchId];
    if (batch !== undefined && useCognitionStore.getState().nodes[batch.parentNodeId] !== undefined) {
      try {
        const result = await openCandidatePage(batch.id, bookmark.canonicalKey);
        useBookmarkStore.getState().attachNode(bookmark.canonicalKey, result.nodeId);
        return result.nodeId;
      } catch {
        // 批次刷新后这个候选已经不在了（H5 整批换）：落到下面的兜底建点，不让书签变死链。
      }
    }
  }

  const nodeId = resolveOrCreateConceptNode({ canonicalKey: bookmark.canonicalKey, label: bookmark.label });
  const originNodeId = bookmark.originNodeId;
  if (originNodeId !== undefined && useCognitionStore.getState().nodes[originNodeId] !== undefined) {
    linkChildToParent(originNodeId, nodeId);
  }
  useBookmarkStore.getState().attachNode(bookmark.canonicalKey, nodeId);
  openNodeContent(nodeId);
  return nodeId;
}

export type ReturnToOriginResult =
  | { ok: true; route: string; mode: 'truncate' | 'rebuild' }
  | { ok: false; reason: string };

/**
 * 「回到收藏处」：回到收藏这条书签时正在读的那一页，剩下的候选还在原地。
 *
 * - 那一页还在视图栈里 → truncateToEntry 精确截断（滚动位置、批次都跟着回来）；
 * - 不在栈里（回退过 / 刷新过 / 导入过）→ 按 originNodeId 重建那一页，并尽量恢复同一批候选；
 * - 连来源节点都没了 → 返回 ok:false，由 UI 提示并给「直接打开这个知识点」的出路。
 *
 * 只动 viewStore（H6）：学习记录、证据、访问计数一律不回滚。
 */
export function returnToOrigin(bookmark: Bookmark): ReturnToOriginResult {
  const { stack } = useViewStore.getState();
  if (bookmark.originViewId !== undefined) {
    const entry = stack.find((item) => item.viewId === bookmark.originViewId);
    if (entry !== undefined && truncateToEntry(entry.viewId)) {
      return { ok: true, route: routeForEntry(entry), mode: 'truncate' };
    }
  }
  const originNodeId = bookmark.originNodeId;
  if (originNodeId !== undefined && useCognitionStore.getState().nodes[originNodeId] !== undefined) {
    const batch = bookmark.originBatchId === undefined
      ? undefined
      : useCognitionStore.getState().batches[bookmark.originBatchId];
    const batchId = batch !== undefined && batch.parentNodeId === originNodeId ? batch.id : undefined;
    const entry = openNodeContent(originNodeId, batchId === undefined ? {} : { batchId });
    return { ok: true, route: routeForEntry(entry), mode: 'rebuild' };
  }
  return {
    ok: false,
    reason: '收藏时那一页已经不在本机工作副本里了（重置或覆盖导入过）。可以直接打开这个知识点。',
  };
}

/** 来源中文名（列表徽标用）。 */
export const BOOKMARK_SOURCE_LABEL: Record<BookmarkSource, string> = {
  candidate: '候选卡',
  keyword: '正文关键词',
  node: '知识点',
};

export interface BookmarkGroup {
  /** 无来源节点时为 undefined（在入口/测量页收藏的）。 */
  originNodeId?: string;
  originLabel: string;
  /** 组内按收藏时间新→旧。 */
  bookmarks: Bookmark[];
}

/**
 * 按「收藏时那一页」分组：用户的诉求是「回到最开始的位置找其他的」，
 * 所以同一页收藏的几条要摆在一起，组头直接给「回到这一页」。
 * 组间按组内最新收藏时间倒序；没有来源的归到最后一组「其他位置」。
 */
export function groupBookmarksByOrigin(
  bookmarks: Bookmark[],
  nodes: Record<string, ConceptNode>,
): BookmarkGroup[] {
  const groups = new Map<string, BookmarkGroup>();
  for (const bookmark of bookmarks) {
    const key = bookmark.originNodeId ?? '__none__';
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        ...(bookmark.originNodeId === undefined ? {} : { originNodeId: bookmark.originNodeId }),
        originLabel: bookmark.originNodeId === undefined
          ? '其他位置'
          : (nodes[bookmark.originNodeId]?.label ?? '已不在图谱里的知识点'),
        bookmarks: [bookmark],
      });
    } else {
      group.bookmarks.push(bookmark);
    }
  }
  const list = [...groups.values()];
  for (const group of list) group.bookmarks.sort((a, b) => b.createdAt - a.createdAt);
  return list.sort((a, b) => {
    // 「其他位置」永远排最后
    if (a.originNodeId === undefined) return 1;
    if (b.originNodeId === undefined) return -1;
    return b.bookmarks[0]!.createdAt - a.bookmarks[0]!.createdAt;
  });
}
