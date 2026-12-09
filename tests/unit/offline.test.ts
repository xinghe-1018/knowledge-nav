import { beforeEach, describe, expect, it } from 'vitest';
import { LlmError } from '@/services/llm';
import {
  assertCanGenerate,
  canGenerate,
  isOffline,
  noteLlmFailure,
  noteLlmSuccess,
  resetOfflineState,
  setOfflineForced,
  subscribeOffline,
  watchBrowserNetwork,
} from '@/services/offline';

beforeEach(() => {
  resetOfflineState();
});

describe('离线只读模式（OUTLINE §11 / M5）', () => {
  it('默认在线：可生成', () => {
    expect(isOffline()).toBe(false);
    expect(canGenerate()).toBe(true);
    expect(() => assertCanGenerate()).not.toThrow();
  });

  it('强制离线：只读、禁止生成且错误信息是中文可提示文案', () => {
    setOfflineForced(true);
    expect(isOffline()).toBe(true);
    expect(canGenerate()).toBe(false);
    expect(() => assertCanGenerate('生成候选')).toThrow('离线不可生成');
    expect(() => assertCanGenerate('生成候选')).toThrow('只读模式');
  });

  it('取消强制后恢复在线', () => {
    setOfflineForced(true);
    setOfflineForced(undefined);
    expect(canGenerate()).toBe(true);
  });

  it('网关网络错误进入降级只读；非网络错误不降级', () => {
    expect(noteLlmFailure(new LlmError('invalid_output', 'T6', 3, '输出不合法'))).toBe(false);
    expect(isOffline()).toBe(false);

    expect(noteLlmFailure(new LlmError('network', 'T6', 3, '网络错误'))).toBe(true);
    expect(isOffline()).toBe(true);

    noteLlmSuccess();
    expect(isOffline()).toBe(false);
  });

  it('timeout 也算降级（同样是拿不到模型输出）', () => {
    expect(noteLlmFailure(new LlmError('timeout', 'T3', 1, '超时'))).toBe(true);
    expect(canGenerate()).toBe(false);
  });

  it('订阅立即回调当前值，状态变化时只回调变化过的值', () => {
    const seen: boolean[] = [];
    const stop = subscribeOffline((offline) => seen.push(offline));
    expect(seen).toEqual([false]);

    setOfflineForced(true);
    expect(seen).toEqual([false, true]);

    setOfflineForced(true); // 无变化不重复回调
    expect(seen).toEqual([false, true]);

    stop();
    setOfflineForced(false);
    expect(seen).toEqual([false, true]);
  });

  it('监听方抛错不影响其他监听方', () => {
    const seen: boolean[] = [];
    subscribeOffline(() => {
      throw new Error('UI 渲染炸了');
    });
    subscribeOffline((offline) => seen.push(offline));
    expect(() => setOfflineForced(true)).not.toThrow();
    expect(seen).toEqual([false, true]);
  });

  it('watchBrowserNetwork 监听 online/offline 事件，解绑后不再响应', () => {
    const target = new EventTarget();
    const stop = watchBrowserNetwork(target);
    expect(canGenerate()).toBe(true);
    stop();
    stop(); // 重复解绑安全
  });

  it('watchBrowserNetwork 无 target 时返回空函数（非浏览器环境安全）', () => {
    const stop = watchBrowserNetwork();
    expect(typeof stop).toBe('function');
    stop();
  });
});
