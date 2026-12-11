/**
 * 检索/布局后端的公开契约（OUTLINE-M11.md §4）。
 *
 * 「后端」= 应用内 Web Worker（M11.1）；Worker 不可用时工厂自动换成 InlineBackend，
 * 两边走同一份 handlers，行为必须 1:1 一致。
 *
 * 协议三条硬规矩（§3 D3）：
 * ① 一请求一 requestId，晚到的旧回包必须丢弃（用户连续切筛选时不能拿旧布局盖新布局）；
 * ② 取消 = postMessage({kind:'cancel'}) + 本地立即 reject(AbortError)；elkjs 不可中断，
 *    所以取消只保证「回包被丢弃 + 不再做后续阶段」，不假装能掐断已经跑起来的布局；
 * ③ 载荷必须 structuredClone 可克隆：只有 string/number/boolean/数组/普通对象，
 *    不许函数、class 实例、React 元素（单测里对布局产物做 structuredClone 冒烟）。
 */
import type { CandidateBatch, ConceptNode, Edge, UserNodeState } from '@/types';
import type { EdgeCollection as KnowledgeEdgeCollection, KnowledgeTree, KnowledgeTreeFilter } from '@/services/knowledgeTree';
import type { LayoutState, SortMode } from '@/services/treeFlow';
import type { TermIndex } from '@/services/termIndex';
import type { TreeLayout } from '@/services/treeLayout';
import type { SimilarCandidate, SimilarHit } from '@/services/dedupe';

/**
 * store 里的边表：Record<edgeId, Edge>（cognitionStore 的 edges）或数组（导出/测试里常见）。
 * 直接复用 knowledgeTree 的联合类型，保证调用两次「同一份输入」的语义完全一致。
 */
export type EdgeCollection = KnowledgeEdgeCollection;

/** 把两种边表形态统一成 [edgeId, Edge] 列表（顺序稳定：Record 按 key 排，数组按原序）。 */
export function edgeEntriesOf(edges: EdgeCollection | undefined): [string, Edge][] {
  if (edges === undefined) return [];
  if (Array.isArray(edges)) return edges.map((edge, index) => [String(index), edge]);
  const record = edges as Readonly<Record<string, Edge>>;
  return Object.keys(record).sort().flatMap((id) => {
    const edge = record[id];
    return edge === undefined ? [] : [[id, edge] as [string, Edge]];
  });
}

/** 布局引擎：flow = TreePage 现在用的力导向 / 分带；elk = treeLayout.ts 的 ELK（带 fallback）。 */
export type LayoutEngine = 'flow' | 'elk';

export interface TreeLayoutInput {
  nodes: Record<string, ConceptNode>;
  edges: EdgeCollection;
  states: Record<string, UserNodeState>;
  /** 候选批（只在 pending 幽灵点上用到）；不传当空。 */
  batches?: Record<string, CandidateBatch>;
  filter: KnowledgeTreeFilter;
  subjectId?: string;
}

export interface TreeLayoutOptions {
  sortMode: SortMode;
  /** 默认 'flow'（页面要的 React Flow 布局）；'elk' 时额外回 elk 字段。 */
  engine?: LayoutEngine;
  /** 仅 elk 引擎：强制走纯 TS 降级布局（单测/排障用）。 */
  forceFallback?: boolean;
}

export interface TreeLayoutRequest {
  kind: 'tree-layout';
  requestId: string;
  input: TreeLayoutInput;
  layout: TreeLayoutOptions;
}

export interface TermIndexRequest {
  kind: 'term-index';
  requestId: string;
  input: {
    nodes: Record<string, ConceptNode>;
    edges: EdgeCollection;
    states: Record<string, UserNodeState>;
  };
}

export interface SearchRequest {
  kind: 'search';
  requestId: string;
  input: {
    /** 只搬 label（节点正文/状态一律不过线，载荷小、克隆快）。 */
    labels: Array<{ id: string; label: string }>;
    query: string;
    /** 命中上限（默认不限，与 M10 的 fuse.search 一致）。 */
    limit?: number;
  };
}

export interface SimilarityRequest {
  kind: 'similarity';
  requestId: string;
  input: {
    label: string;
    candidates: SimilarCandidate[];
    maxDistance?: number;
    limit?: number;
  };
}

export type RetrievalRequest = TreeLayoutRequest | TermIndexRequest | SearchRequest | SimilarityRequest;
export type RetrievalRequestKind = RetrievalRequest['kind'];

export interface CancelRequest {
  kind: 'cancel';
  /** 要取消的那条请求的 requestId。 */
  requestId: string;
}

export type WorkerInboundMessage = RetrievalRequest | CancelRequest;

export interface TreeLayoutResponse {
  kind: 'tree-layout';
  requestId: string;
  ok: true;
  tree: KnowledgeTree;
  /** 页面直接渲染的布局模型（React Flow 的 nodes/edges 原始数据）。 */
  layout: LayoutState;
  /** 仅 engine: 'elk' 时回：treeLayout.ts 的 ELK/tidy 布局结果。 */
  elk?: TreeLayout;
  /** 建树耗时（ms，性能门禁用）。 */
  buildMs: number;
  /** 布局耗时（ms，性能门禁用）。 */
  layoutMs: number;
}

export interface TermIndexResponse {
  kind: 'term-index';
  requestId: string;
  ok: true;
  index: TermIndex;
}

export interface SearchResponse {
  kind: 'search';
  requestId: string;
  ok: true;
  ids: string[];
}

export interface SimilarityResponse {
  kind: 'similarity';
  requestId: string;
  ok: true;
  hits: SimilarHit[];
}

export interface RetrievalFailure {
  requestId: string;
  ok: false;
  error: string;
}

export type RetrievalResponse =
  | TreeLayoutResponse
  | TermIndexResponse
  | SearchResponse
  | SimilarityResponse
  | RetrievalFailure;

export interface RetrievalRequestOptions {
  /** 取消信号：触发即 postMessage cancel + 本地立刻 reject(AbortError)。 */
  signal?: AbortSignal;
  /** 单次请求超时（默认 15000ms），超时 reject「检索线程超时」。 */
  timeoutMs?: number;
}

/**
 * 统一的检索后端（Worker 与 Inline 同一接口）。
 * 只回结果不回过程：需要进度的调用方自己按 requestId 记账。
 */
export interface RetrievalBackend {
  readonly kind: 'worker' | 'inline';
  request(request: RetrievalRequest, options?: RetrievalRequestOptions): Promise<RetrievalResponse>;
  /** 提前把 worker 拉起来（可选，目前 build 时机交给浏览器）。 */
  warmup?(): void;
  dispose(): void;
}

/** requestId 生成器（一个页面一个前缀，方便日志里认）。 */
export function nextRequestId(prefix = 'req'): string {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/** 取消被取消的请求时抛的错（DOMException，与 fetch abort 同形）。 */
export function abortedError(): DOMException {
  return new DOMException('aborted', 'AbortError');
}
