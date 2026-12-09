import { describe, expect, it, vi, afterEach } from 'vitest';
import { fetchModelList, mockModelList, modelListError, normalizeBaseUrl, parseModelPayload } from '@/services/llm/models';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';

afterEach(() => vi.unstubAllGlobals());

describe('parseModelPayload：三种响应形状 + 去重排序', () => {
  it('{data:[{id}]} 去重并排序', () => {
    expect(parseModelPayload({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] })).toEqual(['a', 'b']);
  });
  it('{models:[{id}]} 与字符串数组也认', () => {
    expect(parseModelPayload({ models: [{ id: 'm2' }, { id: 'm1' }] })).toEqual(['m1', 'm2']);
    expect(parseModelPayload({ data: ['z', 'a'] })).toEqual(['a', 'z']);
    expect(parseModelPayload([{ id: 'x' }])).toEqual(['x']);
  });
  it('形状不认识时显式抛错（不裸用 JSON）', () => {
    expect(() => parseModelPayload({ nope: true })).toThrow(/形状不认识/);
    expect(() => parseModelPayload({ data: [{ noId: 1 }] })).toThrow(/形状不认识/);
  });
});

describe('mock 列表（铁律 11）', () => {
  it('deepseek 预设模型在列且确定性', () => {
    expect(mockModelList('deepseek')).toEqual(['deepseek-chat', 'mock-chat', 'mock-reasoner']);
    expect(mockModelList('custom')).toEqual(['mock-chat', 'mock-reasoner']);
  });
  it('mockMode 下不发任何 fetch', async () => {
    const spy = vi.fn(() => Promise.reject(new Error('should not fetch')));
    vi.stubGlobal('fetch', spy);
    const result = await fetchModelList({ ...DEFAULT_SETTINGS, mockMode: true });
    expect(result.mock).toBe(true);
    expect(result.models).toContain('deepseek-chat');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('fetchModelList 真实路径（stub fetch）', () => {
  const real = { ...DEFAULT_SETTINGS, mockMode: false, baseUrl: 'https://gw.example.com/v1/', apiKey: 'sk-test' };
  it('拼 /models 去尾斜杠 + Bearer 头 + 排序结果', async () => {
    const spy = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://gw.example.com/v1/models');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
      return new Response(JSON.stringify({ data: [{ id: 'qwen4-max' }, { id: 'qwen3.8-flash' }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', spy);
    const result = await fetchModelList(real);
    expect(result.mock).toBe(false);
    expect(result.models).toEqual(['qwen3.8-flash', 'qwen4-max']);
  });
  it('401 → 密钥问题提示；404 → 可手填提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('denied', { status: 401 })));
    await expect(fetchModelList(real)).rejects.toThrow(/密钥无效或无权限（HTTP 401）/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    await expect(fetchModelList(real)).rejects.toThrow(/不提供 \/models 列表（HTTP 404）/);
  });
  it('未填密钥且非本地端点 → 显式报错', async () => {
    await expect(fetchModelList({ ...real, apiKey: '' })).rejects.toThrow(/未填 API Key/);
  });
  it('本地端点（ollama）允许无密钥', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })));
    const result = await fetchModelList({ ...real, baseUrl: 'http://localhost:11434/v1', apiKey: '' });
    expect(result.models).toEqual(['qwen2.5:7b']);
  });
});

describe('工具函数', () => {
  it('normalizeBaseUrl 去尾斜杠与空白', () => {
    expect(normalizeBaseUrl(' https://x/v1/// ')).toBe('https://x/v1');
  });
  it('modelListError 分类', () => {
    expect(modelListError(403, 'x')).toMatch(/HTTP 403/);
    expect(modelListError(500, 'boom')).toMatch(/HTTP 500/);
    expect(modelListError(null, 'net down')).toMatch(/net down/);
  });
});