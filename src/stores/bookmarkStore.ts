import { create } from 'zustand';
import type {
  Bookmark,
  BookmarkSource,
  BookmarkStatus,
  CandidateDirection,
  QuizDifficulty,
  Relation,
} from '@/types';
import { newId } from '@/lib/id';
import { canonicalKeyOf } from '@/lib/canonicalKey';

/**
 * 想学书签（2026-12-11 用户 m09891）。
 *
 * 为什么单独一个 store 而不塞进 cognitionStore：书签是**用户意图**（我想学这个），
 * 不是认知记录（我学得怎么样）。混进去会让「导出即学习记录」的语义变浑，
 * 也会让 resetCognition 顺手清掉用户的待学清单。
 *
 * 铁律 2 / H6：本 store 不碰 viewStore，也不碰 cognitionStore；
 * 「回到收藏处」的视图动作在 services/bookmarks.ts 里做。
 * 铁律 4 / H4：收藏候选/关键词时不建节点（nodeId 留空），点开才落点。
 */

/** 收藏一条书签需要的信息；origin* 由 services/bookmarks.captureOrigin() 填。 */
export interface BookmarkInput {
  canonicalKey: string;
  label: string;
  source: BookmarkSource;
  /** 已有节点才给（source='node'）；候选/关键词留空。 */
  nodeId?: string;
  originNodeId?: string;
  originViewId?: string;
  originBatchId?: string;
  reason?: string;
  relation?: Relation;
  direction?: CandidateDirection;
  difficulty?: QuizDifficulty;
}

export interface BookmarkToggleResult {
  /** true=收藏上了（含把已学的重新标回待学）；false=取消收藏。 */
  added: boolean;
  /** 之前已学、这次重新收藏：改回待学并把收藏位置刷新到当前页。 */
  reopened: boolean;
  bookmark?: Bookmark;
}

export interface BookmarkState {
  /** 按收藏时间倒序之外的原始顺序存放（新→旧），展示层自己排序/分组。 */
  bookmarks: Bookmark[];
  /** 收藏 / 取消收藏（同一 canonicalKey 只留一条）。 */
  toggle: (input: BookmarkInput, now?: number) => BookmarkToggleResult;
  /** 只收藏（已存在待学条目时原样返回，不重复追加）。 */
  add: (input: BookmarkInput, now?: number) => Bookmark;
  remove: (id: string) => void;
  removeByKey: (canonicalKey: string) => void;
  setStatus: (id: string, status: BookmarkStatus, now?: number) => void;
  /** 打开知识点时自动标已学并回填 nodeId；返回标记条数（无变化时不写 store）。 */
  markDoneFor: (nodeId: string, canonicalKey: string, now?: number) => number;
  /** 候选/关键词书签落点成节点后回填 nodeId（不改状态）。 */
  attachNode: (canonicalKey: string, nodeId: string) => void;
  clear: () => void;
  /** 从工作副本 / 导入文件恢复（按 canonicalKey 去重，保留较新的一条）。 */
  hydrate: (list: Bookmark[]) => void;
}

/** 可选字段只在有值时写进去：undefined 字段进 IndexedDB 会被结构化克隆保留成 undefined，导出时又要被剥掉。 */
function compact(input: BookmarkInput): Omit<Bookmark, 'id' | 'createdAt' | 'status'> {
  const canonicalKey = canonicalKeyOf(input.canonicalKey);
  return {
    canonicalKey,
    label: input.label.trim().length > 0 ? input.label : canonicalKey,
    source: input.source,
    ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
    ...(input.originNodeId === undefined ? {} : { originNodeId: input.originNodeId }),
    ...(input.originViewId === undefined ? {} : { originViewId: input.originViewId }),
    ...(input.originBatchId === undefined ? {} : { originBatchId: input.originBatchId }),
    ...(input.reason === undefined || input.reason.length === 0 ? {} : { reason: input.reason.slice(0, 20) }),
    ...(input.relation === undefined ? {} : { relation: input.relation }),
    ...(input.direction === undefined ? {} : { direction: input.direction }),
    ...(input.difficulty === undefined ? {} : { difficulty: input.difficulty }),
  };
}

export const useBookmarkStore = create<BookmarkState>()((set, get) => ({
  bookmarks: [],

  add: (input, now = Date.now()) => {
    const base = compact(input);
    const existing = get().bookmarks.find((item) => item.canonicalKey === base.canonicalKey);
    if (existing !== undefined && existing.status === 'pending') return existing;
    let bookmark: Bookmark;
    if (existing === undefined) {
      bookmark = { ...base, id: newId('bookmark'), createdAt: now, status: 'pending' };
    } else {
      // 已学过的再收藏一次 = 想重学：改回待学，并把「收藏位置」刷新到当前这一页。
      // doneAt 用解构剥掉而不是写 undefined：undefined 键会被 IndexedDB 结构化克隆保留，导出时又要剥一次。
      const { doneAt: _dropDoneAt, ...reopenBase } = existing;
      void _dropDoneAt;
      bookmark = { ...reopenBase, ...base, status: 'pending', createdAt: now };
    }
    const rest = get().bookmarks.filter((item) => item.canonicalKey !== base.canonicalKey);
    set({ bookmarks: [bookmark, ...rest] });
    return bookmark;
  },

  toggle: (input, now = Date.now()) => {
    const canonicalKey = canonicalKeyOf(input.canonicalKey);
    const existing = get().bookmarks.find((item) => item.canonicalKey === canonicalKey);
    if (existing !== undefined && existing.status === 'pending') {
      set({ bookmarks: get().bookmarks.filter((item) => item.id !== existing.id) });
      return { added: false, reopened: false };
    }
    const bookmark = get().add(input, now);
    return { added: true, reopened: existing !== undefined, bookmark };
  },

  remove: (id) => set({ bookmarks: get().bookmarks.filter((item) => item.id !== id) }),

  removeByKey: (canonicalKey) => {
    const key = canonicalKeyOf(canonicalKey);
    set({ bookmarks: get().bookmarks.filter((item) => item.canonicalKey !== key) });
  },

  setStatus: (id, status, now = Date.now()) => {
    const next = get().bookmarks.map((item) => {
      if (item.id !== id || item.status === status) return item;
      if (status === 'done') return { ...item, status, doneAt: now };
      const { doneAt: _drop, ...rest } = item;
      void _drop;
      return { ...rest, status };
    });
    set({ bookmarks: next });
  },

  markDoneFor: (nodeId, canonicalKey, now = Date.now()) => {
    const key = canonicalKeyOf(canonicalKey);
    let changed = 0;
    const next = get().bookmarks.map((item) => {
      const hit = item.nodeId === nodeId || item.canonicalKey === key;
      if (!hit) return item;
      // 已学的只补 nodeId（候选书签落点后要知道它现在是哪个节点），不重复计一次「已学」。
      if (item.status === 'done') {
        if (item.nodeId === nodeId) return item;
        changed += 1;
        return { ...item, nodeId };
      }
      changed += 1;
      return { ...item, status: 'done' as const, doneAt: now, nodeId };
    });
    // 无变化不写 store：NodePage 每次打开节点都会调，空写会触发自动保存与订阅者重渲染。
    if (changed > 0) set({ bookmarks: next });
    return changed;
  },

  attachNode: (canonicalKey, nodeId) => {
    const key = canonicalKeyOf(canonicalKey);
    let changed = false;
    const next = get().bookmarks.map((item) => {
      if (item.canonicalKey !== key || item.nodeId === nodeId) return item;
      changed = true;
      return { ...item, nodeId };
    });
    if (changed) set({ bookmarks: next });
  },

  clear: () => set({ bookmarks: [] }),

  hydrate: (list) => {
    const byKey = new Map<string, Bookmark>();
    for (const item of list) {
      const key = canonicalKeyOf(item.canonicalKey);
      const prev = byKey.get(key);
      if (prev === undefined || item.createdAt >= prev.createdAt) byKey.set(key, { ...item, canonicalKey: key });
    }
    set({ bookmarks: [...byKey.values()].sort((a, b) => b.createdAt - a.createdAt) });
  },
}));

/** 待学条数（顶栏计数徽标用）。 */
export function pendingCount(bookmarks: Bookmark[]): number {
  return bookmarks.reduce((sum, item) => (item.status === 'pending' ? sum + 1 : sum), 0);
}

/** 这个概念键是否已在待学清单里（候选卡/关键词胶囊的按下态）。 */
export function isBookmarked(bookmarks: Bookmark[], canonicalKey: string): boolean {
  const key = canonicalKeyOf(canonicalKey);
  return bookmarks.some((item) => item.canonicalKey === key && item.status === 'pending');
}

/** 取某个概念键的书签（不分状态）。 */
export function findBookmark(bookmarks: Bookmark[], canonicalKey: string): Bookmark | undefined {
  const key = canonicalKeyOf(canonicalKey);
  return bookmarks.find((item) => item.canonicalKey === key);
}
