/**
 * 想学书签（m09891）：store 去重/状态机 + 服务的采集、懒落点、回到收藏处。
 * 全程 mock 模式（DEFAULT_SETTINGS.mockMode=true），不发网络。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  findBookmark,
  isBookmarked,
  pendingCount,
  useBookmarkStore,
} from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import {
  captureOrigin,
  groupBookmarksByOrigin,
  openBookmarkTarget,
  returnToOrigin,
  toggleCandidateBookmark,
  toggleKeywordBookmark,
  toggleNodeBookmark,
} from '@/services/bookmarks';
import { openNodeContent, openTree } from '@/services/viewNavigator';
import { createCandidateBatch, createCandidateItem, createConceptNode } from '@/types/factories';
import { zBookmark } from '@/types/schemas';
import type { CandidateBatch, ConceptNode } from '@/types';

let parent: ConceptNode;
let batch: CandidateBatch;

function seed(): void {
  parent = createConceptNode({ label: '机器学习', kind: 'direction', granularity: 0 });
  useCognitionStore.getState().upsertNode(parent);
  batch = createCandidateBatch({
    parentNodeId: parent.id,
    items: [
      createCandidateItem({ label: '线性回归', direction: 'vertical', relation: 'subtopic', reason: '最基础的监督模型', difficulty: 2 }),
      createCandidateItem({ label: '过拟合', direction: 'horizontal', relation: 'confusable', reason: '常与欠拟合混', difficulty: 3 }),
      createCandidateItem({ label: '推荐系统', direction: 'wildcard', relation: 'application', reason: '一个落地场景', difficulty: 4 }),
    ],
  });
  useCognitionStore.getState().addBatch(batch);
  // 视图栈：入口 → 机器学习（带本批候选）
  useViewStore.getState().resetStack();
  useViewStore.getState().pushView({ type: 'entry' });
  openNodeContent(parent.id, { batchId: batch.id });
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useBookmarkStore.getState().clear();
  seed();
});

describe('bookmarkStore：去重与状态机', () => {
  it('同一 canonicalKey 只留一条，重复 add 不追加', () => {
    const store = useBookmarkStore.getState();
    const first = store.add({ canonicalKey: '线性回归', label: '线性回归', source: 'candidate' }, 1000);
    const second = useBookmarkStore.getState().add({ canonicalKey: '线性回归', label: '线性回归', source: 'keyword' }, 2000);
    expect(useBookmarkStore.getState().bookmarks).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(1000);
  });

  it('toggle：待学 → 取消 → 再收藏', () => {
    const input = { canonicalKey: '过拟合', label: '过拟合', source: 'candidate' as const };
    expect(useBookmarkStore.getState().toggle(input, 10).added).toBe(true);
    expect(useBookmarkStore.getState().toggle(input, 20).added).toBe(false);
    expect(useBookmarkStore.getState().bookmarks).toHaveLength(0);
    expect(useBookmarkStore.getState().toggle(input, 30).added).toBe(true);
  });

  it('已学的再收藏一次 = 标回待学并刷新收藏位置，且不留 doneAt 键', () => {
    const store = useBookmarkStore.getState();
    const bookmark = store.add({ canonicalKey: '过拟合', label: '过拟合', source: 'candidate', originNodeId: 'old-node' }, 1000);
    store.setStatus(bookmark.id, 'done', 1500);
    expect(useBookmarkStore.getState().bookmarks[0]!.doneAt).toBe(1500);
    const result = useBookmarkStore.getState().toggle(
      { canonicalKey: '过拟合', label: '过拟合', source: 'candidate', originNodeId: parent.id },
      2000,
    );
    expect(result.added).toBe(true);
    expect(result.reopened).toBe(true);
    const next = useBookmarkStore.getState().bookmarks[0]!;
    expect(next.status).toBe('pending');
    expect(next.originNodeId).toBe(parent.id);
    expect(next.createdAt).toBe(2000);
    expect('doneAt' in next).toBe(false);
  });

  it('markDoneFor：nodeId 与 canonicalKey 两条路都能命中，并回填 nodeId', () => {
    const store = useBookmarkStore.getState();
    store.add({ canonicalKey: '线性回归', label: '线性回归', source: 'candidate' }, 1000);
    const node = createConceptNode({ label: '线性回归', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(node);
    expect(useBookmarkStore.getState().markDoneFor(node.id, node.canonicalKey, 2000)).toBe(1);
    const next = useBookmarkStore.getState().bookmarks[0]!;
    expect(next.status).toBe('done');
    expect(next.nodeId).toBe(node.id);
    expect(next.doneAt).toBe(2000);
  });

  it('markDoneFor 无变化时不写 store（避免每次打开节点都触发自动保存）', () => {
    useBookmarkStore.getState().add({ canonicalKey: '线性回归', label: '线性回归', source: 'candidate' }, 1000);
    const before = useBookmarkStore.getState().bookmarks;
    expect(useBookmarkStore.getState().markDoneFor('node-不存在', '别的概念', 2000)).toBe(0);
    expect(useBookmarkStore.getState().bookmarks).toBe(before);
  });

  it('setStatus 标回待学时剥掉 doneAt 键（而不是写 undefined）', () => {
    const store = useBookmarkStore.getState();
    const bookmark = store.add({ canonicalKey: '推荐系统', label: '推荐系统', source: 'node' }, 1000);
    store.setStatus(bookmark.id, 'done', 1200);
    useBookmarkStore.getState().setStatus(bookmark.id, 'pending', 1300);
    const next = useBookmarkStore.getState().bookmarks[0]!;
    expect(next.status).toBe('pending');
    expect('doneAt' in next).toBe(false);
  });

  it('hydrate 按 canonicalKey 去重，保留较新的一条', () => {
    const store = useBookmarkStore.getState();
    const a = store.add({ canonicalKey: '线性回归', label: '线性回归', source: 'candidate' }, 1000);
    store.clear();
    useBookmarkStore.getState().hydrate([
      { ...a, createdAt: 1000 },
      { ...a, id: 'bookmark- newer', createdAt: 5000, status: 'done', doneAt: 5000 },
    ]);
    const list = useBookmarkStore.getState().bookmarks;
    expect(list).toHaveLength(1);
    expect(list[0]!.createdAt).toBe(5000);
    expect(list[0]!.status).toBe('done');
  });

  it('收藏出来的对象过得了 zBookmark（导出/导入同一份定义）', () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const parsed = zBookmark.safeParse(bookmark);
    expect(parsed.success).toBe(true);
    expect(pendingCount(useBookmarkStore.getState().bookmarks)).toBe(1);
    expect(isBookmarked(useBookmarkStore.getState().bookmarks, '线性回归')).toBe(true);
    expect(findBookmark(useBookmarkStore.getState().bookmarks, '线性回归')?.id).toBe(bookmark.id);
  });
});

describe('captureOrigin：记住收藏时那一页', () => {
  it('栈顶是内容页 → 记 nodeId / viewId / 属于本页的 batchId', () => {
    const origin = captureOrigin();
    const top = useViewStore.getState().stack.at(-1)!;
    expect(origin.originNodeId).toBe(parent.id);
    expect(origin.originViewId).toBe(top.viewId);
    expect(origin.originBatchId).toBe(batch.id);
  });

  it('栈顶是知识树（中转视图）→ 往下找到真正在读的那一页', () => {
    openTree();
    const origin = captureOrigin();
    expect(origin.originNodeId).toBe(parent.id);
    expect(origin.originBatchId).toBe(batch.id);
  });

  it('栈顶批次属于别的节点 → 不记 originBatchId（否则回到来源会摆错候选）', () => {
    const other = createConceptNode({ label: '深度学习', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(other);
    const otherBatch = createCandidateBatch({ parentNodeId: other.id, items: [] });
    useCognitionStore.getState().addBatch(otherBatch);
    openNodeContent(parent.id, { batchId: otherBatch.id });
    expect(captureOrigin().originBatchId).toBeUndefined();
  });

  it('空栈 → 空现场（不抛错）', () => {
    useViewStore.getState().resetStack();
    expect(captureOrigin()).toEqual({});
  });
});

describe('收藏不建节点（H4 懒生成）', () => {
  it('候选卡收藏：节点数不变，候选信息全带上', () => {
    const before = Object.keys(useCognitionStore.getState().nodes).length;
    const result = toggleCandidateBookmark(batch, batch.items[0]!);
    expect(result.added).toBe(true);
    expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(before);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    expect(bookmark.source).toBe('candidate');
    expect(bookmark.nodeId).toBeUndefined();
    expect(bookmark.reason).toBe('最基础的监督模型');
    expect(bookmark.relation).toBe('subtopic');
    expect(bookmark.direction).toBe('vertical');
    expect(bookmark.difficulty).toBe(2);
    expect(bookmark.originNodeId).toBe(parent.id);
    expect(bookmark.originBatchId).toBe(batch.id);
  });

  it('正文关键词收藏：同样不建节点', () => {
    const before = Object.keys(useCognitionStore.getState().nodes).length;
    toggleKeywordBookmark('梯度下降', '梯度下降');
    expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(before);
    expect(useBookmarkStore.getState().bookmarks[0]!.source).toBe('keyword');
  });

  it('收藏当前知识点：节点已存在，直接记 nodeId', () => {
    toggleNodeBookmark(parent);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    expect(bookmark.source).toBe('node');
    expect(bookmark.nodeId).toBe(parent.id);
  });
});

describe('openBookmarkTarget：点开才落点，且父子关系不断', () => {
  it('候选来源 → 走候选落点：建节点 + parentIds + parent 边 + 压栈', async () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const nodeId = await openBookmarkTarget(bookmark);
    const store = useCognitionStore.getState();
    const node = store.nodes[nodeId]!;
    expect(node.label).toBe('线性回归');
    expect(node.parentIds).toContain(parent.id);
    expect(store.edges.some((edge) => edge.from === parent.id && edge.to === nodeId && edge.type === 'parent')).toBe(true);
    expect(useViewStore.getState().stack.at(-1)!.nodeId).toBe(nodeId);
    expect(useBookmarkStore.getState().bookmarks[0]!.nodeId).toBe(nodeId);
  });

  it('非 subtopic 候选：只建引用边，不写 parentIds（与直接点候选同口径）', async () => {
    toggleCandidateBookmark(batch, batch.items[2]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const nodeId = await openBookmarkTarget(bookmark);
    const store = useCognitionStore.getState();
    expect(store.nodes[nodeId]!.parentIds).not.toContain(parent.id);
    expect(store.edges.some((edge) => edge.from === parent.id && edge.to === nodeId && edge.type === 'application')).toBe(true);
  });

  it('关键词来源 → 建壳节点并挂到收藏时那一页下面（不留孤根）', async () => {
    toggleKeywordBookmark('梯度下降');
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const nodeId = await openBookmarkTarget(bookmark);
    const store = useCognitionStore.getState();
    expect(store.nodes[nodeId]!.parentIds).toContain(parent.id);
    expect(store.edges.some((edge) => edge.from === parent.id && edge.to === nodeId && edge.type === 'parent')).toBe(true);
  });

  it('同概念已有节点 → 复用，不新建', async () => {
    const existing = createConceptNode({ label: '线性回归', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(existing);
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const before = Object.keys(useCognitionStore.getState().nodes).length;
    expect(await openBookmarkTarget(bookmark)).toBe(existing.id);
    expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(before);
  });

  it('原批次已刷新掉这个候选 → 兜底建点，书签不变死链', async () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    useCognitionStore.getState().addBatch({ ...batch, items: [batch.items[1]!] });
    const nodeId = await openBookmarkTarget(bookmark);
    expect(useCognitionStore.getState().nodes[nodeId]!.label).toBe('线性回归');
    expect(useCognitionStore.getState().nodes[nodeId]!.parentIds).toContain(parent.id);
  });
});

describe('returnToOrigin：回到收藏那一页接着挑', () => {
  it('那一页还在栈里 → 精确截断，批次与栈深一起回来', async () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    toggleCandidateBookmark(batch, batch.items[1]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    const originViewId = bookmark.originViewId!;
    // 往下钻一层
    await openBookmarkTarget(bookmark);
    expect(useViewStore.getState().stack.length).toBeGreaterThan(2);
    const result = returnToOrigin(bookmark);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe('truncate');
    expect(result.route).toBe('/node/' + encodeURIComponent(parent.id));
    const stack = useViewStore.getState().stack;
    expect(stack.at(-1)!.viewId).toBe(originViewId);
    expect(stack.at(-1)!.nodeId).toBe(parent.id);
    expect(stack.at(-1)!.batchId).toBe(batch.id);
    // 另一条书签还在待学清单里（回到原位就是为了挑它）
    expect(isBookmarked(useBookmarkStore.getState().bookmarks, '过拟合')).toBe(true);
  });

  it('栈里没有那一页（回退/刷新过）→ 按来源节点重建，并恢复同一批候选', () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    useViewStore.getState().resetStack();
    const other = createConceptNode({ label: '别处', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(other);
    openNodeContent(other.id);
    const result = returnToOrigin(bookmark);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe('rebuild');
    const top = useViewStore.getState().stack.at(-1)!;
    expect(top.nodeId).toBe(parent.id);
    expect(top.batchId).toBe(batch.id);
  });

  it('连来源节点都没了 → ok:false 并给中文原因（UI 再给「直接打开」的出路）', () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    useCognitionStore.getState().resetCognition();
    useViewStore.getState().resetStack();
    const result = returnToOrigin(bookmark);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('已经不在本机工作副本里');
  });

  it('H6：回到收藏处只动视图，学习记录/证据/访问计数一律不变', () => {
    toggleCandidateBookmark(batch, batch.items[0]!);
    const bookmark = useBookmarkStore.getState().bookmarks[0]!;
    useCognitionStore.getState().ensureState(parent.id);
    useCognitionStore.getState().patchState(parent.id, { exposure: 'studied', visitCount: 7 });
    useCognitionStore.getState().appendEvidence(parent.id, { source: 'user-mark', at: 1234, detail: '用户标为已理解' });
    const before = JSON.stringify(useCognitionStore.getState().states);
    const nodesBefore = JSON.stringify(useCognitionStore.getState().nodes);
    openNodeContent(createConceptNode({ label: '下游', kind: 'keyword', granularity: 1 }).id);
    returnToOrigin(bookmark);
    expect(JSON.stringify(useCognitionStore.getState().states)).toBe(before);
    expect(JSON.stringify(useCognitionStore.getState().nodes)).toBe(nodesBefore);
  });
});

describe('groupBookmarksByOrigin：同一页收藏的摆一起', () => {
  it('按来源分组，组内新→旧，「其他位置」永远最后', () => {
    const other = createConceptNode({ label: '深度学习', kind: 'keyword', granularity: 1 });
    useCognitionStore.getState().upsertNode(other);
    const store = useBookmarkStore.getState();
    store.add({ canonicalKey: 'a', label: 'A', source: 'candidate', originNodeId: parent.id }, 1000);
    store.add({ canonicalKey: 'b', label: 'B', source: 'candidate', originNodeId: parent.id }, 3000);
    store.add({ canonicalKey: 'c', label: 'C', source: 'keyword', originNodeId: other.id }, 2000);
    store.add({ canonicalKey: 'd', label: 'D', source: 'keyword' }, 9000);
    const groups = groupBookmarksByOrigin(useBookmarkStore.getState().bookmarks, useCognitionStore.getState().nodes);
    expect(groups.map((group) => group.originLabel)).toEqual(['机器学习', '深度学习', '其他位置']);
    expect(groups[0]!.bookmarks.map((item) => item.label)).toEqual(['B', 'A']);
    expect(groups[2]!.originNodeId).toBeUndefined();
  });

  it('来源节点已被删 → 组名如实说「已不在图谱里」，不编一个 label', () => {
    useBookmarkStore.getState().add({ canonicalKey: 'x', label: 'X', source: 'candidate', originNodeId: 'node-没了' }, 1000);
    const groups = groupBookmarksByOrigin(useBookmarkStore.getState().bookmarks, useCognitionStore.getState().nodes);
    expect(groups[0]!.originLabel).toBe('已不在图谱里的知识点');
  });
});
