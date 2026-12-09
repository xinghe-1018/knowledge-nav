import { afterEach, describe, expect, it, vi } from 'vitest';
import { llmFetch, proxyWasUsed, resetProxyDetection, toProxyRequest } from '@/services/llm/transport';

const BASE = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';

afterEach(() => { resetProxyDetection(); vi.unstubAllGlobals(); });

describe('toProxyRequest', () => {
  it('拆出 base 与同源代理路径（models）', () => {
    expect(toProxyRequest(BASE + '/models')).toEqual({ path: '/llm-proxy/models', target: BASE });
  });
  it('chat/completions 与 embeddings 同样可映射', () => {
    expect(toProxyRequest(BASE + '/chat/completions')).toEqual({ path: '/llm-proxy/chat/completions', target: BASE });
    expect(toProxyRequest('https://api.deepseek.com/chat/completions')).toEqual({ path: '/llm-proxy/chat/completions', target: 'https://api.deepseek.com' });
    expect(toProxyRequest(BASE + '/embeddings?x=1')).toEqual({ path: '/llm-proxy/embeddings?x=1', target: BASE });
  });
  it('不认识的后缀与非法 URL 返回 null', () => {
    expect(toProxyRequest(BASE + '/unknown')).toBeNull();
    expect(toProxyRequest('not a url')).toBeNull();
  });
});

describe('llmFetch 直连优先 / CORS 回退', () => {
  it('直连成功不走代理', async () => {
    const direct = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', direct);
    const res = await llmFetch(BASE + '/models');
    expect(res.status).toBe(200);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(proxyWasUsed()).toBe(false);
  });
  it('直连 TypeError 且探活 ok → 带 x-kn-target 走同源代理', async () => {
    const calls: Array<{ url: string; headers?: Headers }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers instanceof Headers ? init.headers : undefined });
      if (url === BASE + '/models') throw new TypeError('Failed to fetch');
      if (url === '/llm-proxy/__health') return new Response('{"ok":true}', { status: 200 });
      return new Response('{"data":[{"id":"qwen4-max"}]}', { status: 200 });
    }));
    const res = await llmFetch(BASE + '/models', { headers: { Authorization: 'Bearer k' } });
    expect(res.status).toBe(200);
    expect(proxyWasUsed()).toBe(true);
    const proxied = calls.find((c) => c.url === '/llm-proxy/models');
    expect(proxied).toBeDefined();
    expect(proxied?.headers?.get('x-kn-target')).toBe(BASE);
    expect(proxied?.headers?.get('authorization')).toBe('Bearer k');
  });
  it('无本机代理时原样抛直连错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/llm-proxy/__health') return new Response('nope', { status: 404 });
      throw new TypeError('Failed to fetch');
    }));
    await expect(llmFetch(BASE + '/models')).rejects.toThrow('Failed to fetch');
    expect(proxyWasUsed()).toBe(false);
  });
});
