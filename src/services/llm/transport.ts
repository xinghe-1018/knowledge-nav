/**
 * 浏览器直连厂商端点优先；遇到 CORS/网络拦截（fetch reject TypeError）时回退同源本机代理
 * '/llm-proxy'（静态预览服务器与 vite dev/preview 均提供，见 vite.config.ts 与预览服务脚本）。
 * 代理只接受本机 Origin、不回 ACAO：第三方站点无法借用户浏览器烧密钥（OUTLINE §12.aa）。
 */
export const PROXY_PREFIX = '/llm-proxy';
const ENDPOINT_SUFFIXES = ['/chat/completions', '/completions', '/models', '/embeddings'];

export interface ProxyRequest {
  path: string;
  target: string;
}

/** 把绝对端点 URL 拆成「同源代理路径 + x-kn-target 目标 base」。不认识的后缀返回 null。 */
export function toProxyRequest(url: string): ProxyRequest | null {
  try {
    const u = new URL(url);
    const suffix = ENDPOINT_SUFFIXES.find((s) => u.pathname.endsWith(s));
    if (suffix === undefined) return null;
    const base = u.origin + u.pathname.slice(0, u.pathname.length - suffix.length);
    return { path: PROXY_PREFIX + suffix + u.search, target: base };
  } catch {
    return null;
  }
}

let proxyAvailable: boolean | null = null;
let lastUsedProxy = false;

/** 探活一次并缓存：'/llm-proxy/__health' 由预览服务器/vite 中间件直接应答。 */
export async function detectLocalProxy(): Promise<boolean> {
  if (proxyAvailable !== null) return proxyAvailable;
  try {
    const res = await fetch(PROXY_PREFIX + '/__health', { cache: 'no-store' });
    proxyAvailable = res.ok;
  } catch {
    proxyAvailable = false;
  }
  return proxyAvailable;
}

/** 仅测试用：重置探活缓存与上次代理标记。 */
export function resetProxyDetection(): void {
  proxyAvailable = null;
  lastUsedProxy = false;
}

export function proxyWasUsed(): boolean {
  return lastUsedProxy;
}

/** 直连优先；CORS/网络失败且本机代理在位才回退代理（密钥只交给用户自己填的端点）。 */
export async function llmFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const effective: RequestInit | undefined =
    init ??
    (input instanceof Request
      ? ({ method: input.method, headers: input.headers, body: input.body ?? undefined, duplex: 'half' } as RequestInit)
      : undefined);
  lastUsedProxy = false;
  try {
    return await fetch(input, effective);
  } catch (directError) {
    if (!(await detectLocalProxy())) throw directError;
    const mapped = toProxyRequest(url);
    if (mapped === null) throw directError;
    const headers = new Headers(init?.headers ?? {});
    headers.set('x-kn-target', mapped.target);
    lastUsedProxy = true;
    return fetch(mapped.path, { ...effective, headers });
  }
}
