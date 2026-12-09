/**
 * 后端启动装配（OUTLINE §10 / §11 / §M4-M5）。
 *
 * UI 层只需要在应用入口调用一次 initializeBackend()，就能拿到「完整后端」的运行时：
 * 1. 恢复工作副本（学习数据 + 视图栈现场 + 设置）；
 * 2. 启动自动保存（debounce 写入，见 autoSave.ts）；
 * 3. 接浏览器离线事件（离线只读模式的前置信号，见 offline.ts）。
 *
 * 这里刻意不碰路由/渲染：谁调用、什么时候重新渲染由 UI 决定。返回的 dispose 用于
 * 页面卸载或测试清理（停自动保存、退订离线监听）。
 */
import { flushWorkspaceNow, restoreWorkspace, startAutoSave } from '@/services/persistence/autoSave';
import { watchBrowserNetwork } from '@/services/offline';
import { db as globalDb, type KnowledgeNavDb } from '@/services/persistence/db';
import { llmCache } from '@/services/llm/cache';
import { applyLocalPreset } from '@/services/localPreset';

export interface BackendOptions {
  /** 指定数据库实例（测试注入用），默认全局 db。 */
  db?: KnowledgeNavDb;
  /** 启动时恢复工作副本，默认 true。 */
  restore?: boolean;
  /** 启动自动保存，默认 true。 */
  autoSave?: boolean;
  /** 自动保存合并毫秒数，默认交给 autoSave（0 = write-through，§10）。 */
  debounceMs?: number;
  /** 监听浏览器在线/离线事件，默认 true（纯前端离线只读，§11）。 */
  watchNetwork?: boolean;
}

export interface BackendHandle {
  /** 是否真的恢复了学习数据（只有设置时不算）。 */
  restored: boolean;
  /** 恢复的视图栈长度。 */
  viewStackLength: number;
  /** 停止自动保存并退订离线监听；可重复调用。 */
  dispose: () => void;
}

/**
 * 启动后端运行时：恢复 → 自动保存 → 网络监听。
 * 恢复失败不阻断应用启动（工作副本损坏时按空库继续，用户仍可导出/导入），
 * 错误只打到 console —— 与 autoSave 的容错口径一致。
 */
export async function initializeBackend(options: BackendOptions = {}): Promise<BackendHandle> {
  const restore = options.restore ?? true;
  const autoSave = options.autoSave ?? true;
  const watchNetwork = options.watchNetwork ?? true;

  let restored = false;
  let viewStackLength = 0;

  if (restore) {
    try {
      const result = await restoreWorkspace({ db: options.db });
      restored = result.restored;
      viewStackLength = result.viewStackLength;
    } catch (error) {
      console.error('[backend] 恢复工作副本失败，按空库继续：', error);
    }
  }

  // 本机预置（仅本机便利）：同源 /local-config.json 存在且尚未配置密钥时灌入厂商/端点/密钥。
  // 自动化与 ?nopreset=1 跳过；失败静默忽略，绝不阻断启动。
  await applyLocalPreset();

  // LLM 输出持久缓存（审计 MAJOR-2）：注入 Dexie 适配器并灌回内存，刷新后 T6/T7/T8 免重烧 token。
  // 失败不阻断启动（退化为内存缓存），与恢复工作副本的容错口径一致。
  const cacheDb = options.db ?? globalDb;
  try {
    llmCache.useAdapter({
      put: (key, value, createdAt) => { void cacheDb.llmCache.put({ key, value, createdAt }).catch(() => {}); },
      remove: (key) => { void cacheDb.llmCache.delete(key).catch(() => {}); },
      clear: () => { void cacheDb.llmCache.clear().catch(() => {}); },
      loadAll: () => cacheDb.llmCache.toArray().then((rows) => rows.map((r) => ({ key: r.key, value: r.value }))),
    });
    await llmCache.hydrate();
  } catch (error) {
    console.error('[backend] LLM 缓存持久化不可用，退化为内存缓存：', error);
  }

  const stopAutoSave = autoSave
    ? startAutoSave({ db: options.db, debounceMs: options.debounceMs })
    : () => {};

  const browserTarget = typeof window === 'undefined' ? undefined : window;
  const stopNetwork = watchNetwork ? watchBrowserNetwork(browserTarget) : () => {};

  /**
   * 离开页面前落盘（§10 崩溃安全的最后一道保险）。
   * 用 visibilitychange(hidden) + pagehide 而不是 beforeunload：后者在移动端常被跳过，
   * 且 IndexedDB 的异步写有时来不及完成——两个事件都挂上，谁先到谁写。
   */
  const flushOnHide = (): void => {
    flushWorkspaceNow({ db: options.db }).catch((error: unknown) => {
      console.error('[backend] 离开页面时落盘失败：', error);
    });
  };
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') flushOnHide();
  };
  const hasDocument = typeof document !== 'undefined';
  if (hasDocument) document.addEventListener('visibilitychange', onVisibilityChange);
  if (browserTarget !== undefined) browserTarget.addEventListener('pagehide', flushOnHide);

  let disposed = false;
  return {
    restored,
    viewStackLength,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopAutoSave();
      stopNetwork();
      if (hasDocument) document.removeEventListener('visibilitychange', onVisibilityChange);
      if (browserTarget !== undefined) browserTarget.removeEventListener('pagehide', flushOnHide);
    },
  };
}
