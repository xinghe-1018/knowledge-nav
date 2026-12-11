import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RetrievalRequest, RetrievalResponse } from '@/services/retrieval/types';

/**
 * Worker 壳的单测（M11.1）：worker 文件本身在真实线程里跑不到测试进程里，
 * 但它的逻辑只有「收消息 / 查取消表 / 调 handleRetrievalRequest / 回包」四步，
 * 所以这里把 self 换成一个假 scope，用动态 import 把壳装进来直接驱动。
 */

type MessageListener = (event: MessageEvent<unknown>) => void;

const posted: unknown[] = [];
let listeners: MessageListener[] = [];

interface FakeScope {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: MessageListener): void;
}

const fakeSelf: FakeScope = {
  postMessage: (message) => { posted.push(message); },
  addEventListener: (type, listener) => { if (type === 'message') listeners.push(listener); },
};

function dispatch(message: unknown): void {
  for (const listener of listeners) listener({ data: message } as MessageEvent<unknown>);
}

async function waitFor<T>(predicate: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = predicate();
    if (value !== undefined) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function responseFor(requestId: string): RetrievalResponse | undefined {
  return posted.find((item): item is RetrievalResponse => {
    const candidate = item as RetrievalResponse;
    return typeof candidate === 'object' && candidate !== null && candidate.requestId === requestId;
  });
}

const labels = [{ id: 'n1', label: '线性代数' }, { id: 'n2', label: '概率论' }];

beforeAll(async () => {
  // worker 壳在模块顶层就抓 self，必须先装好假 scope 再 import。
  (globalThis as unknown as { self: FakeScope }).self = fakeSelf;
  await import('@/workers/retrieval.worker');
});

beforeEach(() => {
  posted.length = 0;
});

describe('retrieval.worker 壳（M11.1）', () => {
  it('收到请求 → 回同 requestId 的结果', async () => {
    dispatch({ kind: 'search', requestId: 'w-1', input: { labels, query: '线性' } } satisfies RetrievalRequest);
    const response = await waitFor(() => responseFor('w-1'));
    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'search') throw new Error('unexpected response');
    expect(response.ids).toEqual(['n1']);
  });

  it('一批请求各自按 requestId 回包，互不串号', async () => {
    dispatch({ kind: 'search', requestId: 'w-a', input: { labels, query: '概率' } } satisfies RetrievalRequest);
    dispatch({ kind: 'similarity', requestId: 'w-b', input: { label: '概率论', candidates: labels } } satisfies RetrievalRequest);
    const a = await waitFor(() => responseFor('w-a'));
    const b = await waitFor(() => responseFor('w-b'));
    if (!a.ok || a.kind !== 'search') throw new Error('unexpected response');
    expect(a.kind).toBe('search');
    expect(b.ok).toBe(true);
    if (!b.ok || b.kind !== 'similarity') throw new Error('unexpected response');
    expect(b.kind).toBe('similarity');
    expect(b.hits[0]?.id).toBe('n2');
  });

  it('cancel 先到：请求不回包（旧结果不覆盖新视图）', async () => {
    dispatch({ kind: 'cancel', requestId: 'w-cancelled' });
    dispatch({ kind: 'search', requestId: 'w-cancelled', input: { labels, query: '线性' } } satisfies RetrievalRequest);
    dispatch({ kind: 'search', requestId: 'w-after', input: { labels, query: '概率' } } satisfies RetrievalRequest);
    await waitFor(() => responseFor('w-after'));
    expect(responseFor('w-cancelled')).toBeUndefined();
  });

  it('取消同一个 id 后再次请求（复用 id）能正常回包', async () => {
    dispatch({ kind: 'cancel', requestId: 'w-reuse' });
    dispatch({ kind: 'search', requestId: 'w-reuse', input: { labels, query: '线性' } } satisfies RetrievalRequest);
    // 上一轮 finally 会把 id 从 cancelled 里删掉；这里再发一次必须能回。
    await new Promise((resolve) => setTimeout(resolve, 20));
    dispatch({ kind: 'search', requestId: 'w-reuse', input: { labels, query: '概率' } } satisfies RetrievalRequest);
    const response = await waitFor(() => responseFor('w-reuse'));
    expect(response.ok).toBe(true);
  });

  it('处理过程抛异常 → 回 {ok:false,error}，主线程不会等到 15s 超时', async () => {
    // 故意给一份坏输入（input 缺失）让 handlers 抛 TypeError。
    dispatch({ kind: 'tree-layout', requestId: 'w-broken' });
    const response = await waitFor(() => responseFor('w-broken'));
    expect(response.ok).toBe(false);
    if (response.ok) throw new Error('unexpected ok');
    expect(typeof response.error).toBe('string');
    expect(response.error.length).toBeGreaterThan(0);
  });

  it('空消息 / 非对象消息被忽略，不抛异常', () => {
    expect(() => dispatch(null)).not.toThrow();
    expect(() => dispatch(undefined)).not.toThrow();
    expect(() => dispatch('hello')).not.toThrow();
    expect(posted).toHaveLength(0);
  });
});
