import { z } from 'zod';
import type { Settings } from '@/types';
import { getProviderPreset } from '@/lib/providers';
import { llmFetch } from './transport';

/** 测试连接成功后拉取的「可访问模型」列表（GET {baseUrl}/models，OpenAI 兼容协议）。 */
export interface ModelListResult {
  models: string[];
  fetchedAt: number;
  mock: boolean;
}

const zEntry = z.object({ id: z.string().min(1) }).passthrough();
const zPayload = z.union([
  z.object({ data: z.array(zEntry) }),
  z.object({ models: z.array(zEntry) }),
  z.object({ data: z.array(z.string().min(1)) }),
  z.array(zEntry),
  z.array(z.string().min(1)),
]);

/** 端点归一：去首尾空白与尾部斜杠，拼 /models 时不会出现双斜杠。 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** mock 模式的确定性列表（铁律 11：不烧 token 也能走完「测试→列表→选模型」）。 */
export function mockModelList(provider: string): string[] {
  const preset = getProviderPreset(provider);
  return [...new Set([preset.model || 'mock-chat', 'mock-chat', 'mock-reasoner'])];
}

/** 容忍 {data:[{id}]} / {models:[{id}]} / 字符串数组三种形状；去重 + 排序。 */
export function parseModelPayload(payload: unknown): string[] {
  const parsed = zPayload.safeParse(payload);
  if (!parsed.success) throw new Error('模型列表响应形状不认识（期望 {data:[{id}]}）');
  const value = parsed.data;
  const rows = Array.isArray(value) ? value : 'data' in value ? value.data : value.models;
  const ids = rows.map((row) => (typeof row === 'string' ? row : row.id));
  return [...new Set(ids)].sort();
}

/** 错误分类：401/403 密钥问题、404 端点不支持列表（可手填）、其余带 HTTP 码。 */
export function modelListError(status: number | null, message: string): string {
  if (status === 401 || status === 403) return '密钥无效或无权限（HTTP ' + status + '）：检查 API Key 与套餐是否开通该端点。';
  if (status === 404) return '该端点不提供 /models 列表（HTTP 404）：可直接手填模型 id。';
  if (status !== null) return '拉取模型列表失败（HTTP ' + status + '）：' + message;
  return '拉取模型列表失败：' + message;
}

export async function fetchModelList(settings: Settings, timeoutMs = 15000): Promise<ModelListResult> {
  if (settings.mockMode) return { models: mockModelList(settings.provider), fetchedAt: Date.now(), mock: true };
  const base = normalizeBaseUrl(settings.baseUrl);
  if (base === '') throw new Error('未填 Base URL，无法拉取模型列表');
  const local = /localhost|127\.0\.0\.1/.test(base);
  if (settings.apiKey.trim() === '' && !local) throw new Error('未填 API Key，无法拉取模型列表');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (settings.apiKey.trim() !== '') headers.Authorization = 'Bearer ' + settings.apiKey;
    const res = await llmFetch(base + '/models', { headers, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw Object.assign(new Error(text.slice(0, 200)), { status: res.status });
    }
    const payload: unknown = await res.json();
    return { models: parseModelPayload(payload), fetchedAt: Date.now(), mock: false };
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === 'AbortError') {
      throw new Error('拉取模型列表超时（' + Math.round(timeoutMs / 1000) + 's）：检查端点可达性。');
    }
    const status = (caught as { status?: number }).status ?? null;
    const message = caught instanceof Error ? caught.message : String(caught);
    throw new Error(modelListError(status, message));
  } finally {
    clearTimeout(timer);
  }
}