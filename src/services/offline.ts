/**
 * 离线只读模式（OUTLINE §11 / §12 M5）。
 *
 * 口径：离线时**浏览**已学节点 / 知识树 / 谱系照常（数据都在 IndexedDB），
 * 生成类动作（T1–T10）禁用并提示「离线不可生成」。本模块只提供状态与判定，
 * 不碰 UI；页面按 canGenerate() / subscribeOffline() 决定按钮禁用与 toast。
 *
 * 为什么不直接读 navigator.onLine：浏览器「连上 WiFi 但没外网」时 onLine 仍为 true，
 * 因此还需要网关网络失败时主动进入「降级只读」，两者取或（任一为真即视为不可生成）。
 */
import { LlmError } from '@/services/llm';

export type OfflineListener = (offline: boolean) => void;

/** 浏览器是否报告离线（SSR / 单测环境无 navigator 时按在线处理）。 */
function browserOffline(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') return false;
  return navigator.onLine === false;
}

/** 网关网络失败导致的「自愿离线」（可被下一次成功调用或手动重置清掉）。 */
let networkDegraded = false;
/** 用户/测试显式覆盖（例如 e2e 模拟离线）。 */
let forced: boolean | undefined;

const listeners = new Set<OfflineListener>();
let lastEmitted: boolean | undefined;

/** 当前是否处于只读模式（浏览器离线 或 网络降级 或 显式强制）。 */
export function isOffline(): boolean {
  if (forced !== undefined) return forced;
  return browserOffline() || networkDegraded;
}

/** 是否允许生成类动作（T1–T10）。 */
export function canGenerate(): boolean {
  return !isOffline();
}

function emit(): void {
  const value = isOffline();
  if (value === lastEmitted) return;
  lastEmitted = value;
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch {
      // 监听方出错不应影响其他监听方（UI 渲染异常不许把状态机带死）
    }
  }
}

/** 订阅只读状态变化；立即回调一次当前值以便初始化 UI。返回取消订阅函数。 */
export function subscribeOffline(listener: OfflineListener): () => void {
  listeners.add(listener);
  // 立即回调也容错：调用方（React 订阅）第一次就抛错不该让订阅本身失败
  try {
    listener(isOffline());
  } catch {
    // 与 emit() 一致：忽略了监听方异常，状态机继续可用
  }
  return () => {
    listeners.delete(listener);
  };
}

/** 显式覆盖（传 undefined 恢复自动判断）。 */
export function setOfflineForced(value: boolean | undefined): void {
  forced = value;
  emit();
}

/** 网关报网络错误时进入降级只读（页面仍可浏览缓存内容）。 */
export function noteLlmFailure(error: unknown): boolean {
  if (!(error instanceof LlmError)) return false;
  if (error.code !== 'network' && error.code !== 'timeout') return false;
  networkDegraded = true;
  emit();
  return true;
}

/** 网关成功调用后解除降级（网络恢复）。 */
export function noteLlmSuccess(): void {
  if (!networkDegraded) return;
  networkDegraded = false;
  emit();
}

/** 生成动作前的守卫：离线时抛中文错误，页面可 catch 后 toast「离线不可生成」。 */
export function assertCanGenerate(action = '生成'): void {
  if (canGenerate()) return;
  throw new Error('离线不可生成：当前处于只读模式（' + action + '需要联网）。浏览已学内容不受影响。');
}

/** 测试用：清空全部覆盖与降级状态。 */
export function resetOfflineState(): void {
  forced = undefined;
  networkDegraded = false;
  lastEmitted = undefined;
  listeners.clear();
}

/**
 * 监听浏览器 online/offline 事件（页面挂载时调用；返回解绑函数）。
 * 非浏览器环境直接返回空函数，避免单测挂 window。
 */
export function watchBrowserNetwork(target?: EventTarget): () => void {
  if (target === undefined) return () => {};
  const onChange = (): void => emit();
  target.addEventListener('online', onChange);
  target.addEventListener('offline', onChange);
  return () => {
    target.removeEventListener('online', onChange);
    target.removeEventListener('offline', onChange);
  };
}
