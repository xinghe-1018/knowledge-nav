/**
 * 检索/布局请求的**唯一实现**（M11.1）。
 *
 * Worker 与 InlineBackend 都调这里：一份逻辑，两种执行环境，行为天然 1:1
 * （单测就是拿 InlineBackend 的结果跟直接调纯函数比对）。
 *
 * 纯函数层：本文件不 import 浏览器 / React / Dexie，只用 pure services + fuse.js。
 * 取消：`isCancelled()` 在阶段之间被检查；elkjs 跑起来后掐不断，
 * 所以取消只保证「不再进入下一阶段 + 回包由 backend 丢弃」。
 */
import Fuse from 'fuse.js';
import { buildKnowledgeTree } from '@/services/knowledgeTree';
import { buildTreeFlow } from '@/services/treeFlow';
import { buildTermIndex } from '@/services/termIndex';
import { findSimilarLabels } from '@/services/dedupe';
import { layoutKnowledgeTree } from '@/services/treeLayout';
import type { RetrievalRequest, RetrievalResponse } from './types';

const now = (): number => (typeof performance === 'undefined' ? Date.now() : performance.now());

/** 取消后回的东西：backend 那边 pending 已经删了，所以这个回包会被直接丢掉。 */
function cancelledResponse(requestId: string): RetrievalResponse {
  return { requestId, ok: false, error: 'cancelled' };
}

/**
 * Fuse 索引很小但重建不便宜（2000 节点 ~4ms），搜索结果又要跟着每次输入刷新，
 * 所以按「label 集合指纹」把上一次的索引留一手：同一棵树里连续打字只建一次。
 */
let fuseCacheKey: string | null = null;
let fuseCache: Fuse<{ id: string; label: string }> | null = null;

function fingerprintOf(labels: ReadonlyArray<{ id: string; label: string }>): string {
  // FNV-1a 32 位：足够区分「同一批 label」，比 JSON.stringify 便宜一个量级。
  let hash = 0x811c9dc5;
  for (const item of labels) {
    const text = item.id + '\u0000' + item.label;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 0x01000193);
  }
  return labels.length.toString(36) + ':' + (hash >>> 0).toString(36);
}

function searchLabels(
  labels: ReadonlyArray<{ id: string; label: string }>,
  query: string,
  limit?: number,
): string[] {
  const key = fingerprintOf(labels);
  if (fuseCache === null || fuseCacheKey !== key) {
    fuseCache = new Fuse(
      labels.map(({ id, label }) => ({ id, label })),
      { keys: ['label'], threshold: 0.4 },
    );
    fuseCacheKey = key;
  }
  const ids = fuseCache.search(query).map((result) => result.item.id);
  return limit === undefined ? ids : ids.slice(0, limit);
}

/** 处理一条请求：Worker 与 InlineBackend 共用。 */
export async function handleRetrievalRequest(
  request: RetrievalRequest,
  isCancelled: () => boolean = () => false,
): Promise<RetrievalResponse> {
  switch (request.kind) {
    case 'tree-layout': {
      const startedAt = now();
      const { input, layout: layoutOptions } = request;
      const tree = buildKnowledgeTree({
        nodes: input.nodes,
        edges: input.edges,
        states: input.states,
        batches: input.batches ?? {},
        filter: input.filter,
        ...(input.subjectId === undefined ? {} : { subjectId: input.subjectId }),
      });
      const builtAt = now();
      if (isCancelled()) return cancelledResponse(request.requestId);
      // 页面要的布局（React Flow 节点/边）一直是 flow；elk 只是 treeLayout.ts 的兼容路径。
      const flow = buildTreeFlow(tree, input.subjectId, layoutOptions.sortMode);
      if (layoutOptions.engine === 'elk') {
        const elk = await layoutKnowledgeTree(tree, { forceFallback: layoutOptions.forceFallback === true });
        if (isCancelled()) return cancelledResponse(request.requestId);
        return {
          kind: 'tree-layout',
          requestId: request.requestId,
          ok: true,
          tree,
          layout: flow,
          elk,
          buildMs: builtAt - startedAt,
          layoutMs: now() - builtAt,
        };
      }
      return {
        kind: 'tree-layout',
        requestId: request.requestId,
        ok: true,
        tree,
        layout: flow,
        buildMs: builtAt - startedAt,
        layoutMs: now() - builtAt,
      };
    }
    case 'term-index': {
      const { input } = request;
      const index = buildTermIndex({ nodes: input.nodes, edges: input.edges, states: input.states });
      return { kind: 'term-index', requestId: request.requestId, ok: true, index };
    }
    case 'search': {
      const { input } = request;
      return {
        kind: 'search',
        requestId: request.requestId,
        ok: true,
        ids: searchLabels(input.labels, input.query, input.limit),
      };
    }
    case 'similarity': {
      const { input } = request;
      return {
        kind: 'similarity',
        requestId: request.requestId,
        ok: true,
        hits: findSimilarLabels(input.label, input.candidates, {
          ...(input.maxDistance === undefined ? {} : { maxDistance: input.maxDistance }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      };
    }
    default: {
      const exhaustive: never = request;
      return { requestId: (exhaustive as RetrievalRequest).requestId, ok: false, error: 'unknown request' };
    }
  }
}

/** 单测用：清掉 Fuse 索引缓存（不然用例之间的 label 指纹可能串味）。 */
export function resetRetrievalHandlerCache(): void {
  fuseCache = null;
  fuseCacheKey = null;
}