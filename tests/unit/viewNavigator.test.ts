import { beforeEach, describe, expect, it } from 'vitest';
import { cognitionSnapshot, useCognitionStore } from '@/stores/cognitionStore';
import { VIEW_STACK_LIMIT, useViewStore } from '@/stores/viewStore';
import {
  BREADCRUMB_LIMIT,
  backStackOf,
  breadcrumbTrail,
  canGoBack,
  goBack,
  openNodeContent,
  openTermDetail,
  openTree,
  pushQuiz,
  refreshBatch,
  saveScrollTop,
  normalizeViewEntry,
  trailEntries,
  truncateToEntry,
} from '@/services/viewNavigator';
import { createConceptNode } from '@/types/factories';

function stack() {
  return useViewStore.getState().stack;
}

function top() {
  const entries = stack();
  return entries[entries.length - 1];
}

describe('viewNavigator 视图栈导航（OUTLINE §6.3 / H6）', () => {
  beforeEach(() => {
    useViewStore.getState().resetStack();
    useCognitionStore.getState().resetCognition();
  });

  it('openNodeContent 压入 node-content 并记录 batchId', () => {
    openNodeContent('node-a', { batchId: 'batch-1' });
    expect(stack()).toHaveLength(1);
    expect(top()).toMatchObject({ type: 'node-content', nodeId: 'node-a', batchId: 'batch-1' });
    expect(top()!.viewId).toMatch(/^view-/);
    expect(typeof top()!.enteredAt).toBe('number');
  });

  it('术语详细页压栈（H9），术语简介弹窗不经过本层所以不会压栈', () => {
    openNodeContent('node-a');
    const entry = openTermDetail('term-1', '特征值', 'node-a');
    expect(entry.type).toBe('term-detail');
    expect(entry.termKey).toBe('term-1');
    expect(stack()).toHaveLength(2);
    expect(top()).toMatchObject({ type: 'term-detail', termKey: 'term-1', nodeId: 'node-a' });
  });

  it('openTree 压栈但不清栈（H14：从树进入后仍可沿原路径回退）', () => {
    openNodeContent('node-a');
    openTree();
    expect(stack().map((entry) => entry.type)).toEqual(['node-content', 'tree']);
  });

  it('pushQuiz 压入 quiz 并校验入口类型', () => {
    pushQuiz('node-direction', 'self-report');
    expect(top()).toMatchObject({ type: 'quiz', nodeId: 'node-direction' });
    expect(() => pushQuiz('node-direction', 'nope' as never)).toThrow(/未知入口类型/);
    expect(() => openNodeContent('')).toThrow(/nodeId 不能为空/);
    expect(() => openTermDetail(' ', '特征值')).toThrow(/termKey 不能为空/);
    expect(() => openTermDetail('term-1', ' ')).toThrow(/术语名为空/);
  });

  it('同一节点再点一次不新增栈项（m08186：正文点到自己的 [[kw]]、候选点回自己）', () => {
    const first = openNodeContent('node-a', { batchId: 'batch-1' });
    const second = openNodeContent('node-a', { batchId: 'batch-2' });
    expect(stack()).toHaveLength(1);
    expect(second.viewId).toBe(first.viewId);
    // 批次更新到最新，避免重进后还拿着旧批（H5 视角：显示的是最新一批）
    expect(top()).toMatchObject({ nodeId: 'node-a', batchId: 'batch-2' });
  });

  it('从知识树点回上一站：收掉中转视图，不出现相邻重复面包屑', () => {
    openNodeContent('node-a');
    openTree();
    expect(stack().map((entry) => entry.type)).toEqual(['node-content', 'tree']);

    const back = openNodeContent('node-a');
    expect(stack()).toHaveLength(1);
    expect(stack()[0]!.viewId).toBe(back.viewId);
    expect(breadcrumbTrail().map((crumb) => crumb.label)).toEqual(['内容']);
  });

  it('A → B → A 的真实往返保留三段栈（不是重复）', () => {
    openNodeContent('node-a');
    openNodeContent('node-b');
    openNodeContent('node-a');
    expect(stack().map((entry) => entry.type)).toEqual(['node-content', 'node-content', 'node-content']);
    expect(stack().map((entry) => entry.nodeId)).toEqual(['node-a', 'node-b', 'node-a']);
    expect(canGoBack()).toBe(true);
    expect(goBack()?.nodeId).toBe('node-b');
  });

  it('术语页点到自己的术语不重压（m08186）', () => {
    const first = openTermDetail('term-1', '特征值');
    expect(stack()).toHaveLength(1);
    const second = openTermDetail('term-1', '特征值');
    expect(stack()).toHaveLength(1);
    expect(second.viewId).toBe(first.viewId);
  });

  it('已经在知识树上再点「知识树」不叠一层（m08186）', () => {
    openNodeContent('node-a');
    openTree();
    openTree();
    expect(stack().map((entry) => entry.type)).toEqual(['node-content', 'tree']);
  });

  it('goBack 只退视图；栈内只剩根视图时返回 undefined', () => {
    openNodeContent('node-a');
    expect(canGoBack()).toBe(false);
    openTree();
    expect(canGoBack()).toBe(true);

    const restored = goBack();
    expect(restored?.type).toBe('node-content');
    expect(restored?.nodeId).toBe('node-a');
    expect(stack()).toHaveLength(1);
    expect(goBack()).toBeUndefined();
    expect(stack()).toHaveLength(1);
  });

  it('goBack 后 cognitionStore 深比较不变（H6：回退不回滚学习记录）', () => {
    const node = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    const store = useCognitionStore.getState();
    store.upsertNode(node);
    store.appendEvidence(node.id, {
      source: 'user-mark',
      at: 10,
      detail: '用户标记理解',
      delta: { mastery: 'understood', confidence: 0.9 },
    });
    store.patchState(node.id, { visitCount: 3, exposure: 'studied' });

    const before = JSON.stringify(cognitionSnapshot());
    openNodeContent(node.id, { batchId: 'batch-1' });
    openTermDetail('term-1', '特征值', node.id);
    goBack();
    goBack();
    const after = JSON.stringify(cognitionSnapshot());
    expect(after).toBe(before);
  });

  it('深度上限 50：超出丢弃最旧一层', () => {
    for (let index = 0; index < VIEW_STACK_LIMIT + 3; index += 1) {
      openNodeContent('node-' + String(index));
    }
    expect(stack()).toHaveLength(VIEW_STACK_LIMIT);
    expect(stack()[0]!.nodeId).toBe('node-3');
  });

  it('refreshBatch 只替换栈顶 batchId，不新增栈项', () => {
    openNodeContent('node-a', { batchId: 'batch-1' });
    const depth = stack().length;
    refreshBatch('batch-2');
    expect(stack()).toHaveLength(depth);
    expect(top()).toMatchObject({ nodeId: 'node-a', batchId: 'batch-2' });
  });

  it('栈顶不是内容页时 refreshBatch no-op（不增栈也不改栈）', () => {
    openNodeContent('node-a', { batchId: 'batch-1' });
    openTermDetail('term-1', '特征值');
    const before = stack();
    refreshBatch('batch-2');
    expect(stack()).toHaveLength(before.length);
    expect(top()!.type).toBe('term-detail');
    // 术语页本身没有 batchId 字段
    expect('batchId' in top()!).toBe(false);
  });

  it('空栈时 refreshBatch / saveScrollTop 不抛错', () => {
    expect(() => refreshBatch('batch-1')).not.toThrow();
    expect(() => saveScrollTop(120)).not.toThrow();
    expect(stack()).toHaveLength(0);
  });

  it('saveScrollTop 记在栈顶；负数归零（schema scrollTop ≥ 0）', () => {
    openNodeContent('node-a');
    saveScrollTop(240.6);
    expect(top()!.scrollTop).toBe(240.6);
    saveScrollTop(-30);
    expect(top()!.scrollTop).toBe(0);
    saveScrollTop(Number.NaN);
    expect(top()!.scrollTop).toBe(0);
  });

  it('breadcrumbTrail 最多 4 级，label 取节点 label，无节点用类型中文名', () => {
    const nodeA = createConceptNode({ label: '线性代数', kind: 'keyword', granularity: 1 });
    const nodeB = createConceptNode({ label: '特征值', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(nodeA);
    useCognitionStore.getState().upsertNode(nodeB);

    openNodeContent(nodeA.id);
    openNodeContent(nodeB.id, { batchId: 'batch-1' });
    openTermDetail('term-1', '特征值');
    openTree();

    const trail = breadcrumbTrail();
    expect(BREADCRUMB_LIMIT).toBe(4);
    // 知识树是中转视图，不上面包屑（m07198）
    expect(trail).toHaveLength(3);
    expect(trail.map((item) => item.label)).toEqual(['线性代数', '特征值', '术语详细']);
    expect(trail.map((item) => item.type)).toEqual(['node-content', 'node-content', 'term-detail']);
    // viewId 必须来自栈内真实 entry（可直接拿来定位）
    const ids = new Set(stack().map((entry) => entry.viewId));
    for (const item of trail) expect(ids.has(item.viewId)).toBe(true);
  });

  it('breadcrumbTrail 超过 4 级时只保留最近 4 级', () => {
    for (let index = 0; index < 6; index += 1) openNodeContent('node-' + String(index));
    const trail = breadcrumbTrail();
    expect(trail).toHaveLength(BREADCRUMB_LIMIT);
    const expected = trailEntries(stack()).map((entry) => entry.viewId);
    expect(trail.map((item) => item.viewId)).toEqual(expected);
  });

  it('trailEntries 先剔掉知识树再截断（最近 4 级仍是最近 4 个知识点）', () => {
    for (let index = 0; index < 5; index += 1) {
      openNodeContent('node-' + String(index));
      openTree();
    }
    const trail = trailEntries(stack());
    expect(trail).toHaveLength(BREADCRUMB_LIMIT);
    expect(trail.every((entry) => entry.type === 'node-content')).toBe(true);
    expect(trail.map((entry) => entry.nodeId)).toEqual(['node-1', 'node-2', 'node-3', 'node-4']);
  });

  it('normalizeViewEntry 把旧栈项按内容补回类型（m07333）', () => {
    const legacy = (extra: Record<string, unknown>) =>
      ({ viewId: 'v-legacy', enteredAt: 1, ...extra }) as unknown as import('@/types').ViewStackEntry;
    expect(normalizeViewEntry(legacy({ type: 'node', nodeId: 'node-a' }))).toMatchObject({
      type: 'node-content',
      nodeId: 'node-a',
      viewId: 'v-legacy',
      enteredAt: 1,
    });
    expect(normalizeViewEntry(legacy({ type: 'term', termKey: 'tdd', nodeId: 'node-a' }))).toMatchObject({
      type: 'term-detail',
      termKey: 'tdd',
    });
    expect(normalizeViewEntry(legacy({ type: 'mystery' }))).toBeNull();
    const known = { viewId: 'v-ok', enteredAt: 4, type: 'node-content' as const, nodeId: 'node-a', batchId: 'batch-1' };
    expect(normalizeViewEntry(known)).toBe(known);
  });

  it('truncateToEntry 按 viewId 截断到该站（面包屑跳转用，m07333）', () => {
    openNodeContent('node-a');
    const b = openNodeContent('node-b');
    openNodeContent('node-c');
    expect(truncateToEntry(b.viewId)).toBe(true);
    expect(stack().map((entry) => entry.nodeId)).toEqual(['node-a', 'node-b']);
  });

  it('truncateToEntry 找不到该站时 no-op 并返回 false（不阻断跳转）', () => {
    openNodeContent('node-a');
    const before = stack().map((entry) => entry.viewId);
    expect(truncateToEntry('view-不存在')).toBe(false);
    expect(stack().map((entry) => entry.viewId)).toEqual(before);
  });

  it('backStackOf 跳过紧邻的知识树：回退直接回到上一个知识点（m07198）', () => {
    openNodeContent('node-a');
    openTree();
    openNodeContent('node-b');
    const { stack: next, target, skippedTransit } = backStackOf(stack());
    expect(next.map((entry) => entry.type)).toEqual(['node-content']);
    expect(target?.nodeId).toBe('node-a');
    expect(skippedTransit).toBe(true);
  });

  it('从知识树直接点进来时 backStackOf 返回空栈（由调用方用父知识点兜底）', () => {
    openTree();
    openNodeContent('node-b');
    const { stack: next, target } = backStackOf(stack());
    expect(next).toHaveLength(0);
    expect(target).toBeUndefined();
  });
});
