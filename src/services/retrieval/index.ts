/** 检索/布局后端的统一出口（页面只从这里 import）。 */
export * from './types';
export {
  DEFAULT_RETRIEVAL_TIMEOUT_MS,
  InlineBackend,
  WorkerBackend,
  createBrowserWorkerPort,
  createRetrievalBackend,
  fallbackToInlineBackend,
  getRetrievalBackend,
  getRetrievalFallbackReason,
  resetRetrievalBackend,
  type RetrievalBackendFactoryOptions,
  type RetrievalWorkerPort,
} from './backend';
export { handleRetrievalRequest, resetRetrievalHandlerCache } from './handlers';