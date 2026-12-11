/**
 * 检索后端的两套实现 + 工厂（M11.1 / M11.2 / M11.4）。
 *
 * - WorkerBackend：真 Web Worker。requestId 对号、晚到旧回包丢弃、AbortSignal → postMessage(cancel)
 *   + 本地立刻 reject(AbortError)、默认 15s 超时、worker onerror 一律 reject 所有在途请求。
 * - InlineBackend：同一份 handlers 直接在主线程跑。vitest(node) 没有 Worker、老浏览器、
 *   Electron file:// 起不来 worker 时用它，行为与 Worker 版一致（只是占主线程）。
 * - 工厂 getRetrievalBackend()：懒创建，Worker 不可用就自动 Inline；运行期 worker 挂了用
 *   fallbackToInlineBackend() 一次切换并 console.warn（页面侧再提示一次「已切回兼容模式」）。
 */
import { handleRetrievalRequest } from './handlers';
import {
  abortedError,
  type CancelRequest,
  type RetrievalBackend,
  type RetrievalRequest,
  type RetrievalRequestOptions,
  type RetrievalResponse,
  type WorkerInboundMessage,
} from './types';

/** 默认超时：布局 2000 节点也就 1.5s 量级，15s 足够兜住卡死。 */
export const DEFAULT_RETRIEVAL_TIMEOUT_MS = 15000;

/**
 * Worker 的最小端口（只用到这三个成员）。
 * 抽成接口是为了单测拿一个假端口就能验 requestId / 取消 / 旧回包丢弃，不必真起线程。
 */
export interface RetrievalWorkerPort {
  postMessage(message: WorkerInboundMessage): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<RetrievalResponse>) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

interface PendingEntry {
  kind: RetrievalRequest['kind'];
  resolve: (response: RetrievalResponse) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  cleanup: () => void;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export class WorkerBackend implements RetrievalBackend {
  readonly kind = 'worker' as const;
  private readonly port: RetrievalWorkerPort;
  private readonly timeoutMs: number;
  private readonly onFatal: ((reason: string) => void) | undefined;
  private readonly pending = new Map<string, PendingEntry>();
  private broken = false;

  constructor(port: RetrievalWorkerPort, options: { timeoutMs?: number; onFatal?: (reason: string) => void } = {}) {
    this.port = port;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_RETRIEVAL_TIMEOUT_MS;
    this.onFatal = options.onFatal;
    port.onmessage = (event) => { this.handleMessage(event.data); };
    port.onerror = (event) => {
      const reason = event instanceof Error ? event.message : 'worker onerror';
      this.failAll('检索线程出错：' + reason);
    };
  }

  /** 只按 requestId 对号：不在 pending 账上的回包（被取消/已被新请求取代）直接丢。 */
  private handleMessage(response: RetrievalResponse): void {
    if (response === null || typeof response !== 'object') return;
    const entry = this.pending.get(response.requestId);
    if (entry === undefined) return;
    // 防御：同 requestId 但 kind 对不上 = 协议错乱的旧包，宁可丢（且**不能**把在途请求从账上删掉，
    // 否则这条 promise 永远等不到回包、又躲过了超时 —— 只会泄漏）。
    if (response.ok && response.kind !== entry.kind) return;
    this.pending.delete(response.requestId);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.cleanup();
    if (response.ok) entry.resolve(response);
    else entry.reject(new Error(response.error));
  }

  private postCancel(requestId: string): void {
    const message: CancelRequest = { kind: 'cancel', requestId };
    try {
      this.port.postMessage(message);
    } catch {
      // worker 已经死了：取消发不出去也没关系，本地 pending 已经清了。
    }
  }

  private failAll(reason: string): void {
    if (this.broken) return;
    this.broken = true;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.cleanup();
      entry.reject(new Error(reason));
    }
    try { this.port.terminate(); } catch { /* 已终止 */ }
    this.onFatal?.(reason);
  }

  request(request: RetrievalRequest, options: RetrievalRequestOptions = {}): Promise<RetrievalResponse> {
    if (this.broken) return Promise.reject(new Error('检索线程不可用'));
    const signal = options.signal;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (signal?.aborted === true) return Promise.reject(abortedError());
    const requestId = request.requestId;
    return new Promise<RetrievalResponse>((resolve, reject) => {
      const entry: PendingEntry = {
        kind: request.kind,
        resolve,
        reject,
        timer: undefined,
        cleanup: () => {
          if (signal !== undefined) signal.removeEventListener('abort', onAbort);
        },
      };
      const onAbort = (): void => {
        if (!this.pending.has(requestId)) return;
        this.pending.delete(requestId);
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        entry.cleanup();
        // 只保证「回包丢弃 + 不再做后续阶段」；已经跑起来的 elkjs 掐不断（§3 D3）。
        this.postCancel(requestId);
        reject(abortedError());
      };
      entry.timer = setTimeout(() => {
        if (!this.pending.delete(requestId)) return;
        entry.cleanup();
        this.postCancel(requestId);
        reject(new Error('检索线程超时（' + timeoutMs + 'ms）'));
      }, timeoutMs);
      this.pending.set(requestId, entry);
      if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true });
      try {
        this.port.postMessage(request);
      } catch (error) {
        if (this.pending.delete(requestId)) {
          if (entry.timer !== undefined) clearTimeout(entry.timer);
          entry.cleanup();
          reject(error);
        }
      }
    });
  }

  dispose(): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.cleanup();
      entry.reject(abortedError());
    }
    this.broken = true;
    try { this.port.terminate(); } catch { /* 已终止 */ }
  }
}

/**
 * 主线程直跑版：行为与 WorkerBackend 对齐（超时/取消都 reject，失败 reject Error）。
 * 用途：vitest（node 无 Worker）、老浏览器、worker 起不来时的降级。
 */
export class InlineBackend implements RetrievalBackend {
  readonly kind = 'inline' as const;
  private readonly timeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_RETRIEVAL_TIMEOUT_MS;
  }

  async request(request: RetrievalRequest, options: RetrievalRequestOptions = {}): Promise<RetrievalResponse> {
    const signal = options.signal;
    if (signal?.aborted === true) throw abortedError();
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const isCancelled = (): boolean => signal?.aborted === true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new Error('检索线程超时（' + timeoutMs + 'ms）')); }, timeoutMs);
    });
    try {
      const response = await Promise.race([handleRetrievalRequest(request, isCancelled), timeout]);
      if (isCancelled()) throw abortedError();
      if (!response.ok) throw new Error(response.error === 'cancelled' ? 'aborted' : response.error);
      return response;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  dispose(): void { /* 主线程版没有资源要放 */ }
}

/**
 * 真 Worker 端口。用 §3 D6 指定的写法（module worker + new URL，不用 eval 内联字符串）。
 * 起不来（没有 Worker / Electron file:// 限制）返回 null，由工厂换 Inline。
 */
export function createBrowserWorkerPort(): RetrievalWorkerPort | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('../../workers/retrieval.worker.ts', import.meta.url), { type: 'module' });
    return worker as unknown as RetrievalWorkerPort;
  } catch (error) {
    console.warn('[retrieval] Web Worker 起不来，改用主线程 Inline 后端（结果一致，可能略慢）', describeError(error));
    return null;
  }
}

export interface RetrievalBackendFactoryOptions {
  /** 强制主线程版（单测 / 排障）。 */
  forceInline?: boolean;
  /** 注入端口工厂（单测用假端口；默认起真 Worker）。 */
  workerPortFactory?: () => RetrievalWorkerPort | null;
  timeoutMs?: number;
  /** worker 运行期挂掉时的回调（工厂内部已换成 Inline）。 */
  onWorkerFallback?: (reason: string) => void;
}

/** 建一个新后端（不碰单例）：Worker 可用就用 Worker，否则 Inline。 */
export function createRetrievalBackend(options: RetrievalBackendFactoryOptions = {}): RetrievalBackend {
  if (options.forceInline === true) return new InlineBackend({ timeoutMs: options.timeoutMs });
  const portFactory = options.workerPortFactory ?? createBrowserWorkerPort;
  let port: RetrievalWorkerPort | null = null;
  try {
    port = portFactory();
  } catch (error) {
    console.warn('[retrieval] 创建检索线程失败，改用主线程 Inline 后端', describeError(error));
    port = null;
  }
  if (port === null) return new InlineBackend({ timeoutMs: options.timeoutMs });
  return new WorkerBackend(port, {
    timeoutMs: options.timeoutMs,
    onFatal: (reason) => {
      workerFallbackReason = reason;
      options.onWorkerFallback?.(reason);
    },
  });
}

let singleton: RetrievalBackend | null = null;
let workerFallbackReason: string | null = null;

/** 页面用的单例后端（懒创建）。 */
export function getRetrievalBackend(): RetrievalBackend {
  if (singleton === null) singleton = createRetrievalBackend();
  return singleton;
}

/** 运行期 worker 挂了：换成 Inline 并返回新后端，调用方拿它重试一次即可。 */
export function fallbackToInlineBackend(reason: string): RetrievalBackend {
  workerFallbackReason = reason;
  const previous = singleton;
  singleton = new InlineBackend();
  if (previous !== null && previous !== singleton) previous.dispose();
  console.warn('[retrieval] 已切回兼容模式（' + reason + '）：检索与布局在主线程算，结果一致，可能略慢');
  return singleton;
}

/** worker 是否已经降级过（页面据此决定要不要弹「已切回兼容模式」）。 */
export function getRetrievalFallbackReason(): string | null {
  return workerFallbackReason;
}

/** 单测/热重载用：重置单例（传后端则设为它）。 */
export function resetRetrievalBackend(backend: RetrievalBackend | null = null): void {
  if (singleton !== null) singleton.dispose();
  singleton = backend;
  workerFallbackReason = null;
}