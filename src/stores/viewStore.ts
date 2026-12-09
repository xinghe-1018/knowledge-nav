import { create } from 'zustand';
import type { ViewStackEntry } from '@/types';
import { newId } from '@/lib/id';

/** 视图栈深度上限（OUTLINE §3.2 / §6.3）。 */
export const VIEW_STACK_LIMIT = 50;

export interface ViewState {
  /** 栈底为第一个入口视图，栈顶为当前视图。 */
  stack: ViewStackEntry[];
  /** 压栈并返回完整 entry；超过深度上限时丢弃最旧的一层。 */
  pushView: (entry: Omit<ViewStackEntry, 'viewId' | 'enteredAt'> & Partial<Pick<ViewStackEntry, 'viewId' | 'enteredAt'>>) => ViewStackEntry;
  /** 回退一层并返回新的栈顶；栈内只剩根视图时返回 undefined（不回退到空白）。 */
  popView: () => ViewStackEntry | undefined;
  /** 刷新候选后更新当前视图记录的 batchId（刷新不压栈，OUTLINE §6.3）。 */
  updateTopBatch: (batchId: string) => void;
  /**
   * 补齐栈顶条目的上下文字段（不压栈）：quiz 拿到方向节点后补 nodeId、
   * 测量结束后补 quizSessionId（回退时据此恢复报告），内容页补 batchId。
   */
  patchTop: (patch: Partial<Pick<ViewStackEntry, 'nodeId' | 'batchId' | 'quizSessionId' | 'scrollTop'>>) => void;
  setScrollTop: (scrollTop: number) => void;
  resetStack: () => void;
  /** 从持久化工作副本恢复视图栈（M4，OUTLINE §6.3 / §10）。 */
  hydrateStack: (entries: ViewStackEntry[]) => void;
}

/**
 * 视图栈（OUTLINE §6.3）。
 * 铁律 2：本 store 的任何操作都不得修改 cognitionStore —— 回退只退视图。
 */
export const useViewStore = create<ViewState>()((set, get) => ({
  stack: [],

  pushView: (entry) => {
    const full: ViewStackEntry = {
      ...entry,
      viewId: entry.viewId ?? newId('view'),
      enteredAt: entry.enteredAt ?? Date.now(),
    };
    set((state) => {
      const next = [...state.stack, full];
      if (next.length > VIEW_STACK_LIMIT) next.splice(0, next.length - VIEW_STACK_LIMIT);
      return { stack: next };
    });
    return full;
  },

  popView: () => {
    const { stack } = get();
    if (stack.length <= 1) return undefined;
    const next = stack.slice(0, -1);
    set({ stack: next });
    return next[next.length - 1];
  },

  patchTop: (patch) => {
    const { stack } = get();
    if (stack.length === 0) return;
    const next = [...stack];
    next[next.length - 1] = { ...next[next.length - 1], ...patch };
    set({ stack: next });
  },

  updateTopBatch: (batchId) => {
    const { stack } = get();
    if (stack.length === 0) return;
    const next = [...stack];
    next[next.length - 1] = { ...next[next.length - 1], batchId };
    set({ stack: next });
  },

  setScrollTop: (scrollTop) => {
    const { stack } = get();
    if (stack.length === 0) return;
    const next = [...stack];
    next[next.length - 1] = { ...next[next.length - 1], scrollTop };
    set({ stack: next });
  },

  resetStack: () => set({ stack: [] }),

  hydrateStack: (entries) => set({ stack: entries.slice(-VIEW_STACK_LIMIT) }),
}));

/** 当前视图（栈顶），空栈时 undefined。 */
export function currentView(): ViewStackEntry | undefined {
  const { stack } = useViewStore.getState();
  return stack[stack.length - 1];
}
