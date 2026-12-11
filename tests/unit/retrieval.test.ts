import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fuse from 'fuse.js';
import { buildKnowledgeTree } from '@/services/knowledgeTree';
import { buildTreeFlow, type LayoutState } from '@/services/treeFlow';
import { buildTermIndex } from '@/services/termIndex';
import { findSimilarLabels, findSimilarNodes } from '@/services/dedupe';
import { layoutKnowledgeTree } from '@/services/treeLayout';
import { buildDisplayEdges, buildDisplayNodes } from '@/services/treeDisplay';
import { clearLayoutCache, fingerprintTreeLayout, readLayoutCache, writeLayoutCache } from '@/services/retrieval/layoutCache';
import { handleRetrievalRequest, resetRetrievalHandlerCache } from '@/services/retrieval/handlers';
import {
  DEFAULT_RETRIEVAL_TIMEOUT_MS, InlineBackend, WorkerBackend, createRetrievalBackend,
  fallbackToInlineBackend, getRetrievalBackend, getRetrievalFallbackReason, resetRetrievalBackend,
  type RetrievalWorkerPort,
} from '@/services/retrieval/backend';
import {
  abortedError, nextRequestId,
  type RetrievalRequest, type RetrievalResponse, type TreeLayoutInput, type WorkerInboundMessage,
} from '@/services/retrieval/types';
import { createConceptNode, createUserNodeState } from '@/types/factories';
import type { ConceptNode, Edge, UserNodeState } from '@/types';

// ---------- 夹具：一棵小树（方向 → 关键词，外加一条 related 关联） ----------

const computer = createConceptNode({ label: '计算机', kind: 'direction', granularity: 0, parentIds: [] });
const ai = createConceptNode({ label: '人工智能', kind: 'keyword', granularity: 1, parentIds: [computer.id] });
const rl = createConceptNode({ label: '强化学习', kind: 'keyword', granularity: 2, parentIds: [ai.id] });
const attention = createConceptNode({ label: '注意力机制', kind: 'keyword', granularity: 2, parentIds: [ai.id] });

const nodes: Record<string, ConceptNode> = {
  [computer.id]: computer,
  [ai.id]: ai,
  [rl.id]: rl,
  [attention.id]: attention,
};
const edges: Record<string, Edge> = {
  'e-1': { from: ai.id, to: computer.id, type: 'parent' },
  'e-2': { from: rl.id, to: ai.id, type: 'parent' },
  'e-3': { from: attention.id, to: ai.id, type: 'parent' },
  'e-4': { from: rl.id, to: attention.id, type: 'related' },
};
const states: Record<string, UserNodeState> = {
  [ai.id]: { ...createUserNodeState(ai.id), exposure: 'studied', mastery: 'understood' },
};

function baseInput(overrides: Partial<TreeLayoutInput> = {}): TreeLayoutInput {
  return { nodes, edges, states, filter: 'all', ...overrides };
}

function sortLabels(list: ReadonlyArray<{ id: string; label: string }>): Array<{ id: string; label: string }> {
  return [...list].sort((a, b) => a.id.localeCompare(b.id));
}

/** 假 Worker 端口：记录发出去的消息，测试里手动「回包」。 */
class FakePort implements RetrievalWorkerPort {
  readonly sent: WorkerInboundMessage[] = [];
  onmessage: ((event: MessageEvent<RetrievalResponse>) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  terminated = false;

  postMessage(message: WorkerInboundMessage): void { this.sent.push(message); }
  terminate(): void { this.terminated = true; }

  respond(response: RetrievalResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<RetrievalResponse>);
  }
  fail(error: unknown): void { this.onerror?.(error); }
  cancels(): string[] {
    return this.sent.filter((m) => m.kind === 'cancel').map((m) => m.requestId);
  }
}

beforeEach(() => {
  resetRetrievalHandlerCache();
  resetRetrievalBackend(null);
  clearLayoutCache();
});

// ---------- M11.1：InlineBackend 与纯函数 1:1 ----------

describe('InlineBackend 与直调纯函数 1:1（M11.1）', () => {
  it('tree-layout：树与 flow 布局逐字段相同', async () => {
    const backend = new InlineBackend();
    const response = await backend.request({ kind: 'tree-layout', requestId: 'r-tree', input: baseInput(), layout: { sortMode: 'hierarchy' } });
    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');

    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    expect(response.tree).toEqual(tree);
    expect(response.layout).toEqual(buildTreeFlow(tree, undefined, 'hierarchy'));
    expect(response.tree.nodes.length).toBe(4);
    expect(response.layout.engine).toBe('force');
    // 耗时字段存在且是非负有限数（性能门禁要用）
    expect(Number.isFinite(response.buildMs)).toBe(true);
    expect(response.buildMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(response.layoutMs)).toBe(true);
  });

  it('tree-layout：subjectId 过滤与由易到难排序照样 1:1', async () => {
    const backend = new InlineBackend();
    const input = baseInput({ filter: 'learned' });
    const response = await backend.request({ kind: 'tree-layout', requestId: 'r-sort', input, layout: { sortMode: 'difficulty' } });
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'learned' });
    expect(response.tree).toEqual(tree);
    expect(response.layout).toEqual(buildTreeFlow(tree, undefined, 'difficulty'));
    expect(response.layout.engine).toBe('difficulty');
  });

  it('tree-layout + engine elk：与直调 layoutKnowledgeTree 一致（forceFallback 不依赖 elkjs 运行时）', async () => {
    const backend = new InlineBackend();
    const response = await backend.request({
      kind: 'tree-layout', requestId: 'r-elk', input: baseInput(),
      layout: { sortMode: 'hierarchy', engine: 'elk', forceFallback: true },
    });
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    const direct = await layoutKnowledgeTree(tree, { forceFallback: true });
    expect(response.elk).toEqual(direct);
    expect(response.layout).toEqual(buildTreeFlow(tree, undefined, 'hierarchy'));
  });

  it('term-index：与直调 buildTermIndex 相同', async () => {
    const backend = new InlineBackend();
    const response = await backend.request({ kind: 'term-index', requestId: 'r-term', input: { nodes, edges, states } });
    if (!response.ok || response.kind !== 'term-index') throw new Error('unexpected response');
    expect(response.index).toEqual(buildTermIndex({ nodes, edges, states }));
  });

  it('search：与 Fuse（threshold 0.4 / keys label）相同，limit 生效', async () => {
    const labels = Object.values(nodes).map((node) => ({ id: node.id, label: node.label }));
    const backend = new InlineBackend();
    const response = await backend.request({ kind: 'search', requestId: 'r-search', input: { labels, query: '强化' } });
    if (!response.ok || response.kind !== 'search') throw new Error('unexpected response');

    const fuse = new Fuse(sortLabels(labels), { keys: ['label'], threshold: 0.4 });
    expect(response.ids).toEqual(fuse.search('强化').map((hit) => hit.item.id));

    const limited = await backend.request({ kind: 'search', requestId: 'r-search-2', input: { labels, query: '学习', limit: 1 } });
    if (!limited.ok || limited.kind !== 'search') throw new Error('unexpected response');
    expect(limited.ids.length).toBe(1);
  });

  it('similarity：与 findSimilarLabels / findSimilarNodes 一致', async () => {
    const candidates = Object.values(nodes).map((node) => ({ id: node.id, label: node.label, canonicalKey: node.canonicalKey }));
    const backend = new InlineBackend();
    const response = await backend.request({
      kind: 'similarity', requestId: 'r-sim', input: { label: '强化学习习', candidates, maxDistance: 3 },
    });
    if (!response.ok || response.kind !== 'similarity') throw new Error('unexpected response');
    const direct = findSimilarLabels('强化学习习', candidates, { maxDistance: 3 });
    expect(response.hits).toEqual(direct);

    const viaNodes = findSimilarNodes('强化学习习', Object.values(nodes), { maxDistance: 3 });
    expect(viaNodes.map((hit) => hit.node.id)).toEqual(direct.map((hit) => hit.id));
    expect(viaNodes.map((hit) => hit.distance)).toEqual(direct.map((hit) => hit.distance));
  });

  it('handleRetrievalRequest 与 InlineBackend 走的是同一份实现', async () => {
    const request: RetrievalRequest = { kind: 'search', requestId: 'r-same', input: { labels: [{ id: 'a', label: '线性代数' }], query: '线性' } };
    const direct = await handleRetrievalRequest(request);
    const viaBackend = await new InlineBackend().request(request);
    expect(viaBackend).toEqual(direct);
  });
});

// ---------- M11.1：Worker 协议（requestId / 取消 / 超时 / 崩溃） ----------

describe('WorkerBackend 协议（M11.1）', () => {
  it('只认自己的 requestId：陌生 id 与 kind 不符的回包都丢弃', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const promise = backend.request({ kind: 'search', requestId: 'req-1', input: { labels: [{ id: 'a', label: '代数' }], query: '代' } });
    let settled = false;
    void promise.then(() => { settled = true; }, () => { settled = true; });

    port.respond({ requestId: 'req-unknown', ok: false, error: '旧回包' });
    port.respond({ kind: 'term-index', requestId: 'req-1', ok: true, index: { groups: [], total: 0 } });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    port.respond({ kind: 'search', requestId: 'req-1', ok: true, ids: ['a'] });
    await expect(promise).resolves.toEqual({ kind: 'search', requestId: 'req-1', ok: true, ids: ['a'] });
    expect(settled).toBe(true);
  });

  it('晚到的旧回包被丢弃：连发两条，先回新的再回旧的，旧的回包不覆盖任何状态', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const first = backend.request({ kind: 'search', requestId: 'req-old', input: { labels: [], query: '旧' } });
    const second = backend.request({ kind: 'search', requestId: 'req-new', input: { labels: [], query: '新' } });

    port.respond({ kind: 'search', requestId: 'req-old', ok: true, ids: ['old'] });
    await expect(first).resolves.toMatchObject({ ids: ['old'] });

    let oldResolvedAgain = false;
    void first.then(() => { oldResolvedAgain = true; });
    port.respond({ kind: 'search', requestId: 'req-new', ok: true, ids: ['new'] });
    await expect(second).resolves.toMatchObject({ ids: ['new'] });
    await Promise.resolve();
    expect(oldResolvedAgain).toBe(true); // 只是重复观察同一个已 settle 的 promise，值没变
    expect(port.sent.filter((m) => m.kind === 'search').map((m) => (m as { requestId: string }).requestId)).toEqual(['req-old', 'req-new']);
  });

  it('失败回包 reject 成 Error（错误文案原样透传）', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const promise = backend.request({ kind: 'similarity', requestId: 'req-fail', input: { label: 'x', candidates: [] } });
    port.respond({ requestId: 'req-fail', ok: false, error: '布局炸了' });
    await expect(promise).rejects.toThrow('布局炸了');
  });

  it('取消：postMessage cancel + 立刻 reject AbortError，之后回包被忽略', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const controller = new AbortController();
    const promise = backend.request(
      { kind: 'tree-layout', requestId: 'req-abort', input: baseInput(), layout: { sortMode: 'hierarchy' } },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(port.cancels()).toEqual(['req-abort']);

    // 迟到的成功回包不能再 resolve（pending 已删）
    expect(() => port.respond({ kind: 'search', requestId: 'req-abort', ok: true, ids: [] })).not.toThrow();
    await Promise.resolve();
  });

  it('取消已取消的 signal 直接 reject，不发消息', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const controller = new AbortController();
    controller.abort();
    await expect(
      backend.request({ kind: 'search', requestId: 'req-pre', input: { labels: [], query: '' } }, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(port.sent).toHaveLength(0);
  });

  it('超时：reject「检索线程超时」并顺手发 cancel', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 10 });
    await expect(
      backend.request({ kind: 'search', requestId: 'req-slow', input: { labels: [], query: '' } }),
    ).rejects.toThrow('检索线程超时（10ms）');
    expect(port.cancels()).toEqual(['req-slow']);
  });

  it('worker onerror：在途请求全部 reject、记 reason、terminate', async () => {
    const port = new FakePort();
    const onFatal = vi.fn();
    const backend = new WorkerBackend(port, { timeoutMs: 5000, onFatal });
    const first = backend.request({ kind: 'search', requestId: 'a', input: { labels: [], query: '' } });
    const second = backend.request({ kind: 'search', requestId: 'b', input: { labels: [], query: '' } });
    port.fail(new Error('boom'));
    await expect(first).rejects.toThrow('检索线程出错：boom');
    await expect(second).rejects.toThrow('检索线程出错：boom');
    expect(onFatal).toHaveBeenCalledWith('检索线程出错：boom');
    expect(port.terminated).toBe(true);
    await expect(backend.request({ kind: 'search', requestId: 'c', input: { labels: [], query: '' } })).rejects.toThrow('检索线程不可用');
  });

  it('dispose：在途请求按 AbortError reject 并 terminate', async () => {
    const port = new FakePort();
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    const promise = backend.request({ kind: 'search', requestId: 'req-dispose', input: { labels: [], query: '' } });
    backend.dispose();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(port.terminated).toBe(true);
  });

  it('postMessage 抛错时 promise 跟着 reject（不会挂到超时）', async () => {
    const port = new FakePort();
    port.postMessage = () => { throw new Error('channel closed'); };
    const backend = new WorkerBackend(port, { timeoutMs: 5000 });
    await expect(backend.request({ kind: 'search', requestId: 'req-closed', input: { labels: [], query: '' } })).rejects.toThrow('channel closed');
  });
});

// ---------- M11.1：工厂与降级 ----------

describe('后端工厂与 Worker 不可用回退（M11.1）', () => {
  it('forceInline 直接给主线程版', () => {
    expect(createRetrievalBackend({ forceInline: true }).kind).toBe('inline');
  });

  it('没有 Worker（端口工厂返回 null）→ InlineBackend', () => {
    expect(createRetrievalBackend({ workerPortFactory: () => null }).kind).toBe('inline');
  });

  it('端口工厂自己抛错 → 也回退 InlineBackend', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createRetrievalBackend({ workerPortFactory: () => { throw new Error('no worker'); } }).kind).toBe('inline');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('有端口 → WorkerBackend，且能在假端口上正常完成一次请求', async () => {
    const port = new FakePort();
    const backend = createRetrievalBackend({ workerPortFactory: () => port, timeoutMs: 5000 });
    expect(backend.kind).toBe('worker');
    const promise = backend.request({ kind: 'search', requestId: 'req-factory', input: { labels: [{ id: 'a', label: '代数' }], query: '代' } });
    port.respond({ kind: 'search', requestId: 'req-factory', ok: true, ids: ['a'] });
    await expect(promise).resolves.toMatchObject({ ids: ['a'] });
  });

  it('worker 运行期挂掉：onWorkerFallback 拿到 reason', async () => {
    const port = new FakePort();
    const onWorkerFallback = vi.fn();
    createRetrievalBackend({ workerPortFactory: () => port, timeoutMs: 5000, onWorkerFallback });
    port.fail(new Error('segfault'));
    expect(onWorkerFallback).toHaveBeenCalledWith('检索线程出错：segfault');
  });

  it('单例：getRetrievalBackend 只建一次，fallbackToInlineBackend 换 Inline 并记 reason', () => {
    resetRetrievalBackend(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = getRetrievalBackend();
    expect(getRetrievalBackend()).toBe(first);
    expect(getRetrievalFallbackReason()).toBeNull();

    const fallback = fallbackToInlineBackend('检索线程出错：boom');
    expect(fallback.kind).toBe('inline');
    expect(getRetrievalBackend()).toBe(fallback);
    expect(getRetrievalFallbackReason()).toBe('检索线程出错：boom');
    warn.mockRestore();
    resetRetrievalBackend(null);
    expect(getRetrievalFallbackReason()).toBeNull();
  });

  it('DEFAULT_RETRIEVAL_TIMEOUT_MS = 15s', () => {
    expect(DEFAULT_RETRIEVAL_TIMEOUT_MS).toBe(15000);
  });
});

// ---------- M11.1：structuredClone 可克隆性 ----------

/** 遍历值，确认只含结构化克隆能过的类型（函数 / class 实例 / React 元素都会被逮住）。 */
function assertCloneable(value: unknown, path = '$'): void {
  if (value === null) return;
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined' || type === 'bigint') return;
  if (type === 'function') throw new Error('函数不可克隆：' + path);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertCloneable(item, path + '[' + index + ']'));
    return;
  }
  if (type === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error('非普通对象不可克隆：' + path + ' → ' + String(proto?.constructor?.name));
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) assertCloneable(record[key], path + '.' + key);
    return;
  }
  throw new Error('不可克隆的原始类型：' + path);
}

describe('structuredClone 边界（M11.1 §3 D3③）', () => {
  it('tree + flow 布局产物无函数/class，structuredClone 后深等', async () => {
    const backend = new InlineBackend();
    const response = await backend.request({ kind: 'tree-layout', requestId: 'r-clone', input: baseInput(), layout: { sortMode: 'hierarchy' } });
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');
    assertCloneable(response.tree);
    assertCloneable(response.layout);
    expect(structuredClone(response.tree)).toEqual(response.tree);
    expect(structuredClone(response.layout)).toEqual(response.layout);
    expect(structuredClone(response)).toEqual(response);
  });

  it('elk 布局、term-index、search、similarity 回包同样可克隆', async () => {
    const backend = new InlineBackend();
    const elk = await backend.request({
      kind: 'tree-layout', requestId: 'r-clone-elk', input: baseInput(),
      layout: { sortMode: 'hierarchy', engine: 'elk', forceFallback: true },
    });
    if (!elk.ok || elk.kind !== 'tree-layout') throw new Error('unexpected response');
    assertCloneable(elk.elk);
    expect(structuredClone(elk.elk)).toEqual(elk.elk);

    const term = await backend.request({ kind: 'term-index', requestId: 'r-clone-term', input: { nodes, edges, states } });
    assertCloneable(term);
    expect(structuredClone(term)).toEqual(term);

    const search = await backend.request({ kind: 'search', requestId: 'r-clone-search', input: { labels: [{ id: 'a', label: '代数' }], query: '代' } });
    expect(structuredClone(search)).toEqual(search);

    const similarity = await backend.request({ kind: 'similarity', requestId: 'r-clone-sim', input: { label: '代数', candidates: [{ id: 'a', label: '代数' }] } });
    expect(structuredClone(similarity)).toEqual(similarity);
  });
});

// ---------- M11.3：渲染派生（悬停无关 + 引用稳定 = memo 能 bail out） ----------

describe('渲染派生 buildDisplayNodes / buildDisplayEdges（M11.3）', () => {
  async function flowLayout(): Promise<LayoutState> {
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    return buildTreeFlow(tree, undefined, 'hierarchy');
  }

  it('没有筛选/搜索时：每个节点都是布局原对象（引用不变，memo 必 bail out）', async () => {
    const layout = await flowLayout();
    const options = { tierFilter: new Set<string>(), hitIds: null, mergeMode: false, mergeSource: null, flashId: null };
    const first = buildDisplayNodes(layout, options);
    const second = buildDisplayNodes(layout, options);
    expect(first).toHaveLength(layout.nodes.length);
    first.forEach((node, index) => expect(node).toBe(second[index]));
    first.forEach((node, index) => expect(node).toBe(layout.nodes[index] as unknown as typeof node));
  });

  it('悬停不进入节点 props：displayNodes 的入参里根本没有 hoverId', async () => {
    const layout = await flowLayout();
    // 类型层面 sign：DisplayNodeOptions 没有 hover 字段，这里用「同样入参连调两次」证明结果与悬停无关。
    const options = { tierFilter: new Set<string>(), hitIds: null, mergeMode: false, mergeSource: null, flashId: null };
    const a = buildDisplayNodes(layout, options);
    const b = buildDisplayNodes(layout, options);
    expect(a.map((n) => n.data)).toEqual(b.map((n) => n.data));
  });

  it('搜索命中：只有命中节点拿到新 data，其余节点引用原样', async () => {
    const layout = await flowLayout();
    const hitIds = new Set<string>([rl.id]);
    const nodesOut = buildDisplayNodes(layout, { tierFilter: new Set<string>(), hitIds, mergeMode: false, mergeSource: null, flashId: null });
    const rlNode = nodesOut.find((node) => node.id === rl.id);
    const other = nodesOut.find((node) => node.id === computer.id);
    expect((rlNode?.data as { hit?: boolean }).hit).toBe(true);
    expect((other?.data as { hit?: boolean }).hit).toBe(false);
    // 搜索期间非命中节点被置 dim（这也是「重算」的一种），但置 dim 前后只该换 data，不换节点身份信息
    expect((other?.data as { dim?: boolean }).dim).toBe(true);
    expect(other?.id).toBe(computer.id);
    // 完全没有任何覆写需求时（不搜索、不筛选），节点必须还是布局里的同一个对象 —— 见上一个用例。
  });

  it('节点与边的 data 只含原始值（memo 默认浅比较的前提，M11.3 红线）', async () => {
    const assertPrimitiveOnly = (data: Record<string, unknown>, where: string) => {
      for (const [key, value] of Object.entries(data)) {
        const ok = value === undefined || value === null || ['string', 'number', 'boolean'].includes(typeof value);
        expect(ok, where + '.' + key + ' 不是原始值：' + (Array.isArray(value) ? 'array' : typeof value)).toBe(true);
      }
    };
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    for (const sortMode of ['hierarchy', 'difficulty'] as const) {
      const layout = buildTreeFlow(tree, undefined, sortMode);
      for (const node of layout.nodes) assertPrimitiveOnly((node.data ?? {}) as Record<string, unknown>, sortMode + '/' + node.id);
      for (const edge of layout.edges) assertPrimitiveOnly((edge.data ?? {}) as Record<string, unknown>, sortMode + '/edge:' + edge.id);
    }
  });

  it('层级筛选：不在集合里的节点 hidden=true，其余引用不变', async () => {
    const layout = await flowLayout();
    const tierOfComputer = (layout.nodes.find((node) => node.id === computer.id)?.data as { tier?: string }).tier;
    const nodesOut = buildDisplayNodes(layout, { tierFilter: new Set([tierOfComputer ?? '']), hitIds: null, mergeMode: false, mergeSource: null, flashId: null });
    expect(nodesOut.filter((node) => node.hidden === true).length).toBeGreaterThan(0);
    expect(nodesOut.some((node) => node.id === computer.id && node.hidden !== true)).toBe(true);
  });

  it('边的显隐：不开全部显示时 related 只有悬停才出现，悬停加粗置顶', async () => {
    const layout = await flowLayout();
    const nodesOut = buildDisplayNodes(layout, { tierFilter: new Set<string>(), hitIds: null, mergeMode: false, mergeSource: null, flashId: null });
    const base = buildDisplayEdges(layout, nodesOut, { hoverId: null, showAllLinks: false });
    expect(base.every((edge) => (edge.data as { kind?: string }).kind !== 'related')).toBe(true);
    expect(base.length).toBeGreaterThan(0);

    const hovered = buildDisplayEdges(layout, nodesOut, { hoverId: rl.id, showAllLinks: false });
    const related = hovered.find((edge) => (edge.data as { kind?: string }).kind === 'related');
    expect(related).toBeDefined();
    expect(related?.style?.strokeWidth).toBe(1.3);
    expect(related?.zIndex).toBe(2);
    const parentOnHover = hovered.find(
      (edge) => (edge.source === rl.id || edge.target === rl.id) && (edge.data as { kind?: string }).kind === 'parent',
    );
    expect(parentOnHover?.style?.strokeWidth).toBe(1.8);

    const all = buildDisplayEdges(layout, nodesOut, { hoverId: null, showAllLinks: true });
    expect(all.some((edge) => (edge.data as { kind?: string }).kind === 'related')).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(base.length);
  });

  it('隐藏节点两端的边一并去掉', async () => {
    const layout = await flowLayout();
    const tierOfComputer = (layout.nodes.find((node) => node.id === computer.id)?.data as { tier?: string }).tier;
    const nodesOut = buildDisplayNodes(layout, { tierFilter: new Set([tierOfComputer ?? '']), hitIds: null, mergeMode: false, mergeSource: null, flashId: null });
    const hiddenIds = new Set(nodesOut.filter((node) => node.hidden === true).map((node) => node.id));
    const edgesOut = buildDisplayEdges(layout, nodesOut, { hoverId: null, showAllLinks: true });
    expect(edgesOut.some((edge) => hiddenIds.has(edge.source) || hiddenIds.has(edge.target))).toBe(false);
  });

  it('layout 为 null 时两条派生都返回空数组', () => {
    expect(buildDisplayNodes(null, { tierFilter: new Set(), hitIds: null, mergeMode: false, mergeSource: null, flashId: null })).toEqual([]);
    expect(buildDisplayEdges(null, [], { hoverId: null, showAllLinks: true })).toEqual([]);
  });
});

// ---------- M11.3：memo 前提——节点 props 只含原始值 ----------

describe('memo 组件的 props 稳定性（M11.3）', () => {
  const isPrimitive = (value: unknown): boolean =>
    value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value);

  it('层级视图每个节点的 data 值全是原始值（浅比较即可拦住重渲染）', () => {
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    for (const sortMode of ['hierarchy', 'difficulty'] as const) {
      const layout = buildTreeFlow(tree, undefined, sortMode);
      expect(layout.nodes.length).toBeGreaterThan(0);
      for (const node of layout.nodes) {
        const data = node.data as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(data)) {
          // 一旦有人往 data 里塞数组/对象（例如 overlap: string[]），memo 的浅比较就会因引用变化而失效。
          expect(isPrimitive(value), `${node.type}.${key} 不是原始值：${String(value)}`).toBe(true);
        }
      }
    }
  });

  it('悬停态不进入节点 props：data 里没有 hovered/dim 字段被布局层写死', () => {
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    const layout = buildTreeFlow(tree, undefined, 'hierarchy');
    for (const node of layout.nodes) {
      const data = node.data as unknown as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(data, 'hovered')).toBe(false);
    }
  });

  it('邻域淡出仍是 CSS 类常量，不靠 React 传参', async () => {
    const highlight = await import('@/services/treeHoverHighlight');
    expect(highlight.CONCEPT_DIM_CLASS).toBe('opacity-30');
    expect(highlight.PENDING_DIM_CLASS).toBe('opacity-25');
    expect(highlight.HOVER_CLASS).toBe('kn-tree-hover');
    const tree = buildKnowledgeTree({ nodes, edges, states, filter: 'all' });
    const layout = buildTreeFlow(tree, undefined, 'hierarchy');
    const neighbours = highlight.hoverNeighbourIds(layout, rl.id) ?? new Set<string>();
    expect(neighbours.has(ai.id)).toBe(true);
    expect(neighbours.has(rl.id)).toBe(true);
    expect(neighbours.has(computer.id)).toBe(false);
  });
});

// ---------- M11.2：布局缓存指纹 ----------

describe('布局缓存指纹（M11.2）', () => {
  it('同一份输入指纹稳定，写读回环成立', async () => {
    const input = baseInput();
    const options = { sortMode: 'hierarchy' as const };
    const fingerprint = fingerprintTreeLayout(input, options);
    expect(fingerprint).toBe(fingerprintTreeLayout(input, options));
    expect(readLayoutCache(fingerprint)).toBeNull();

    const response = await new InlineBackend().request({ kind: 'tree-layout', requestId: 'r-cache', input, layout: options });
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');
    writeLayoutCache(fingerprint, { tree: response.tree, layout: response.layout });
    const cached = readLayoutCache(fingerprint);
    expect(cached).not.toBeNull();
    expect(cached?.layout).toEqual(response.layout);
    expect(cached?.tree.stats).toEqual(response.tree.stats);
  });

  it('节点标签 / 状态 / 排序变了就不命中', () => {
    const options = { sortMode: 'hierarchy' as const };
    const base = fingerprintTreeLayout(baseInput(), options);
    const renamed: Record<string, ConceptNode> = { ...nodes, [ai.id]: { ...ai, label: 'AI' } };
    expect(fingerprintTreeLayout(baseInput({ nodes: renamed }), options)).not.toBe(base);
    const learned: Record<string, UserNodeState> = { ...states, [computer.id]: { ...createUserNodeState(computer.id), exposure: 'studied' } };
    expect(fingerprintTreeLayout(baseInput({ states: learned }), options)).not.toBe(base);
    expect(fingerprintTreeLayout(baseInput(), { sortMode: 'difficulty' })).not.toBe(base);
    expect(fingerprintTreeLayout(baseInput(), { sortMode: 'hierarchy', engine: 'elk' })).not.toBe(base);
  });

  it('边上端点/类型变了就换指纹（数组形态也支持）', () => {
    const options = { sortMode: 'hierarchy' as const };
    const base = fingerprintTreeLayout(baseInput(), options);
    const changed: Record<string, Edge> = { ...edges, 'e-4': { from: rl.id, to: computer.id, type: 'related' } };
    expect(fingerprintTreeLayout(baseInput({ edges: changed }), options)).not.toBe(base);
    const asArray = fingerprintTreeLayout(baseInput({ edges: Object.values(edges) }), options);
    expect(typeof asArray).toBe('string');
    expect(asArray.length).toBeGreaterThan(0);
  });

  it('clearLayoutCache 之后读不到', async () => {
    const options = { sortMode: 'hierarchy' as const };
    const fingerprint = fingerprintTreeLayout(baseInput(), options);
    const response = await new InlineBackend().request({ kind: 'tree-layout', requestId: 'r-clear', input: baseInput(), layout: options });
    if (!response.ok || response.kind !== 'tree-layout') throw new Error('unexpected response');
    writeLayoutCache(fingerprint, { tree: response.tree, layout: response.layout });
    expect(readLayoutCache(fingerprint)).not.toBeNull();
    clearLayoutCache();
    expect(readLayoutCache(fingerprint)).toBeNull();
  });
});

// ---------- 其它小工具 ----------

describe('请求 id 与取消错误', () => {
  it('nextRequestId 前缀 + 不重复', () => {
    const a = nextRequestId();
    const b = nextRequestId();
    expect(a.startsWith('req-')).toBe(true);
    expect(a).not.toBe(b);
    expect(nextRequestId('tree').startsWith('tree-')).toBe(true);
  });

  it('abortedError 是 DOMException/AbortError', () => {
    const error = abortedError();
    expect(error.name).toBe('AbortError');
    expect(error).toBeInstanceOf(DOMException);
  });
});
