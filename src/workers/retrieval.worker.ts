/**
 * 检索/布局 Worker（M11.1 壳）。
 *
 * 这里**只做三件事**：收消息、查取消表、把活交给纯函数 handleRetrievalRequest、回包。
 * 任何业务逻辑都不许写在这（单测覆盖不到 worker 线程，写了等于没测）。
 *
 * 协议（OUTLINE-M11 §3 D3）：
 * - 一请求一 requestId；
 * - 收到 {kind:'cancel', requestId} 记进 cancelled；请求跑完/回包前检查，取消了就不回包；
 * - 异常也回 {ok:false,error}，让主线程 reject 而不是等 15s 超时。
 */
import { handleRetrievalRequest } from '@/services/retrieval/handlers';
import type { RetrievalRequest, RetrievalResponse } from '@/services/retrieval/types';

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

/** 只有全局 self 是 worker scope（tsconfig 用 DOM lib，直接 self 会按 Window 推断）。 */
const scope = self as unknown as WorkerScope;

/** 已被取消的 requestId（请求开始前就取消也算）。 */
const cancelled = new Set<string>();

scope.addEventListener('message', (event) => {
  const message = event.data as
    | { kind: 'cancel'; requestId: string }
    | RetrievalRequest
    | undefined;
  if (message === undefined || message === null || typeof message !== 'object') return;
  if (message.kind === 'cancel') {
    cancelled.add(message.requestId);
    return;
  }
  const request = message;
  const isCancelled = (): boolean => cancelled.has(request.requestId);
  void (async () => {
    try {
      const response = await handleRetrievalRequest(request, isCancelled);
      if (!isCancelled()) scope.postMessage(response);
    } catch (error) {
      if (!isCancelled()) {
        const failure: RetrievalResponse = {
          requestId: request.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
        scope.postMessage(failure);
      }
    } finally {
      cancelled.delete(request.requestId);
    }
  })();
});

export {};