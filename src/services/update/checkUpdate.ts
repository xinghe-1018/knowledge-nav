import { APP_VERSION, UPDATE_CHECK_THROTTLE_MS, UPDATE_CHECK_TIMEOUT_MS } from '@/lib/constants';

/**
 * 检查更新（M8.3）。
 *
 * 两条权威源，按运行渠道分开：
 *  - desktop（Electron 安装包）：GitHub Release。只有「tag 更新 + 资产里有 win-x64 安装包」才算 available；
 *    只发了源码没传安装包时如实说「安装包尚未上传」，绝不把「能看 Release 页」说成「能升级」。
 *  - web（浏览器里的纯前端）：npm registry。GitHub 只作次要信息（Release notes / 主页链接）。
 *
 * 设计要点：
 *  - 不引 semver，自己比版本；
 *  - 两个请求并发且互不影响（一个挂掉另一个仍能给出可用信息）；
 *  - 8 秒硬超时（AbortController），任何失败都落成 status:'error'，绝不抛未捕获错误；
 *  - 10 分钟节流（内存 + localStorage），force 可跳过；只在用户点击 / 显式自动检查时发请求；
 *  - 请求只带 accept 头，绝不携带 apiKey 或任何用户数据。
 */

export type UpdateChannel = 'desktop' | 'web';
export type UpdateStatus = 'idle' | 'checking' | 'latest' | 'available' | 'error';

export interface ReleaseInfo {
  /** 去掉前导 v 的版本号，如 '0.3.0'。 */
  version: string;
  /** 原始 tag，如 'v0.3.0'。 */
  tag: string;
  publishedAt?: string;
  htmlUrl: string;
  /** Release 正文，截断到 600 字以内（避免把整篇文章塞进设置页）。 */
  notes?: string;
  /** Windows x64 安装包下载地址；没有资产时为空。 */
  installerUrl?: string;
  installerSize?: number;
}

export interface UpdateResult {
  status: UpdateStatus;
  /** 当前运行版本（构建期注入的 package.json.version）。 */
  current: string;
  release?: ReleaseInfo;
  npmVersion?: string;
  channel: UpdateChannel;
  checkedAt: number;
  message?: string;
  /** desktop 专有：tag 已更新但安装包资产还没上传。 */
  pendingInstaller?: boolean;
}

export const GITHUB_RELEASES_LATEST_URL =
  'https://api.github.com/repos/xinghe-1018/knowledge-nav/releases/latest';
export const NPM_LATEST_URL = 'https://registry.npmjs.org/knowledge-nav/latest';
export const RELEASE_PAGE_URL = 'https://github.com/xinghe-1018/knowledge-nav/releases/latest';
export const NPM_PACKAGE_URL = 'https://www.npmjs.com/package/knowledge-nav';

const CACHE_KEY = 'kn-update-check-v1';
const NOTES_LIMIT = 600;

/* ------------------------------------------------------------------ 版本比较 */

interface ParsedVersion {
  core: number[];
  pre: string | null;
  valid: boolean;
}

function parseVersion(raw: string): ParsedVersion {
  const text = String(raw ?? '').trim().replace(/^[vV]/, '');
  const match = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/.exec(text);
  if (!match) return { core: [], pre: null, valid: false };
  return { core: match[1].split('.').map((part) => Number(part)), pre: match[2] ?? null, valid: true };
}

/**
 * 比较两个版本号：a > b 返回 1，a < b 返回 -1，相等返回 0。
 * 规则（OUTLINE-NEXT §3 M8.3）：去前导 v、按 . 分段数值比较、缺段补 0、
 * 预发布版 < 同核心的正式版（1.0.0-rc.1 < 1.0.0）、预发布之间按字典序。
 * 任一侧不是规整版本号时，退化成「去 v 后整串字典序」，保证不抛错、结果稳定可测。
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa.valid || !pb.valid) {
    const sa = String(a ?? '').trim().replace(/^[vV]/, '');
    const sb = String(b ?? '').trim().replace(/^[vV]/, '');
    if (sa === sb) return 0;
    return sa < sb ? -1 : 1;
  }
  const length = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < length; i += 1) {
    const left = pa.core[i] ?? 0;
    const right = pb.core[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  if (pa.pre === null && pb.pre === null) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre < pb.pre ? -1 : 1;
}

/* -------------------------------------------------------------------- 渠道 */

/** Electron 安装版的 UA 里带 Electron；浏览器里的纯前端走 web。 */
export function detectChannel(userAgent?: string): UpdateChannel {
  const ua = userAgent ?? (typeof navigator === 'undefined' ? '' : navigator.userAgent);
  return ua.includes('Electron') ? 'desktop' : 'web';
}

/* ---------------------------------------------------------------- 解析纯函数 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 资产名要像 Windows x64 安装包（knowledge-nav-0.3.0-win-x64-setup.exe）。 */
function pickInstallerAsset(assets: unknown[]): { url: string; size?: number } | null {
  const records: Record<string, unknown>[] = [];
  for (const asset of assets) {
    const record = asRecord(asset);
    if (record) records.push(record);
  }
  const named = (record: Record<string, unknown>): string => (asString(record.name) ?? '').toLowerCase();
  const matched = records.find((record) => /win-x64-setup\.exe$/.test(named(record)))
    ?? records.find((record) => named(record).includes('win-x64') && named(record).endsWith('.exe'));
  if (!matched) return null;
  const url = asString(matched.browser_download_url);
  if (!url) return null;
  return { url, size: asNumber(matched.size) };
}

/** GitHub /releases/latest 的 JSON → ReleaseInfo。字段缺失就返回 null（不猜）。 */
export function parseGitHubRelease(payload: unknown): ReleaseInfo | null {
  const record = asRecord(payload);
  if (!record) return null;
  const tag = asString(record.tag_name);
  if (!tag) return null;
  const body = asString(record.body);
  const assets = Array.isArray(record.assets) ? record.assets : [];
  const installer = pickInstallerAsset(assets);
  const info: ReleaseInfo = {
    version: tag.trim().replace(/^[vV]/, ''),
    tag: tag.trim(),
    htmlUrl: asString(record.html_url) ?? RELEASE_PAGE_URL,
  };
  const publishedAt = asString(record.published_at);
  if (publishedAt) info.publishedAt = publishedAt;
  if (body) info.notes = truncate(body.trim(), NOTES_LIMIT);
  if (installer) {
    info.installerUrl = installer.url;
    if (installer.size !== undefined) info.installerSize = installer.size;
  }
  return info;
}

/** npm /latest 的 JSON → version 字符串；拿不到就是 null。 */
export function parseNpmLatest(payload: unknown): string | null {
  const record = asRecord(payload);
  if (!record) return null;
  return asString(record.version) ?? null;
}

/* ------------------------------------------------------------------ 缓存/节流 */

interface CacheEntry {
  at: number;
  channel: UpdateChannel;
  result: UpdateResult;
}

let memoryCache: CacheEntry | null = null;

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function readCacheEntry(): CacheEntry | null {
  if (memoryCache) return memoryCache;
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    const record = asRecord(parsed);
    const result = asRecord(record?.result);
    if (!record || !result) return null;
    if (typeof record.at !== 'number' || typeof result.current !== 'string') return null;
    if (result.channel !== 'desktop' && result.channel !== 'web') return null;
    memoryCache = parsed as unknown as CacheEntry;
    return memoryCache;
  } catch {
    return null;
  }
}

function writeCacheEntry(entry: CacheEntry): void {
  memoryCache = entry;
  const store = storage();
  if (!store) return;
  try {
    store.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* 存不进去就算（隐私模式 / 配额满），不影响本次结果 */
  }
}

/** 清掉缓存的检查结果（测试与「强制重查」用）。 */
export function resetUpdateCache(): void {
  memoryCache = null;
  try {
    storage()?.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/** 读上次的检查结果（设置页首屏展示「上次检查：…」用），没有就 null。 */
export function peekCachedUpdate(): UpdateResult | null {
  return readCacheEntry()?.result ?? null;
}

/* ------------------------------------------------------------------ 请求层 */

type FetchOutcome = { ok: true; data: unknown } | { ok: false; message: string };

function httpMessage(status: number): string {
  if (status === 403 || status === 429) return '更新源限流了（GitHub 未认证每小时 60 次），过一会儿再试';
  if (status === 404) return '更新源上还没有发布版本';
  return `更新源返回 HTTP ${status}，暂时查不了`;
}

function transportMessage(error: unknown, timedOut: boolean): string {
  if (timedOut) return '请求超时（8 秒没有响应），检查网络后再试';
  const name = asRecord(error)?.name;
  if (name === 'AbortError') return '检查已取消';
  return '网络不可达（可能断网、被代理或防火墙拦了，也可能该地址无法直连）';
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
  isTimedOut: () => boolean,
): Promise<FetchOutcome> {
  try {
    const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal });
    if (!response.ok) return { ok: false, message: httpMessage(response.status) };
    return { ok: true, data: await response.json() };
  } catch (error) {
    return { ok: false, message: transportMessage(error, isTimedOut()) };
  }
}

/* ---------------------------------------------------------------- checkUpdate */

export interface UpdateCheckOptions {
  /** 跳过 10 分钟节流（用户点「重试」或 force 时用）。 */
  force?: boolean;
  signal?: AbortSignal;
  /** 测试注入：自定义 fetch / 时钟 / 渠道 / 超时；生产一律不传。 */
  fetchImpl?: typeof fetch;
  now?: () => number;
  channel?: UpdateChannel;
  timeoutMs?: number;
}

export async function checkUpdate(options: UpdateCheckOptions = {}): Promise<UpdateResult> {
  const now = options.now ?? (() => Date.now());
  const channel = options.channel ?? detectChannel();
  const timeoutMs = options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS;

  if (!options.force) {
    const cached = readCacheEntry();
    if (cached && cached.channel === channel && now() - cached.at < UPDATE_CHECK_THROTTLE_MS) {
      return { ...cached.result, checkedAt: cached.at };
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  try {
    const [github, npm] = await Promise.all([
      fetchJson(fetchImpl, GITHUB_RELEASES_LATEST_URL, controller.signal, () => timedOut),
      fetchJson(fetchImpl, NPM_LATEST_URL, controller.signal, () => timedOut),
    ]);

    const release = github.ok ? parseGitHubRelease(github.data) : null;
    const npmVersion = npm.ok ? parseNpmLatest(npm.data) : null;
    const checkedAt = now();
    const base: UpdateResult = { status: 'idle', current: APP_VERSION, channel, checkedAt };
    if (release) base.release = release;
    if (npmVersion) base.npmVersion = npmVersion;

    const result =
      channel === 'desktop'
        ? buildDesktopResult(base, github, release)
        : buildWebResult(base, npm, npmVersion);

    if (result.status === 'latest' || result.status === 'available') {
      writeCacheEntry({ at: checkedAt, channel, result });
    }
    return result;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

function buildDesktopResult(base: UpdateResult, github: FetchOutcome, release: ReleaseInfo | null): UpdateResult {
  if (!github.ok) {
    return { ...base, status: 'error', message: `${github.message}（桌面版以 GitHub Release 为准）` };
  }
  if (!release) {
    return { ...base, status: 'error', message: 'GitHub Release 数据看不懂（接口可能改了），先手动看一眼 Release 页' };
  }
  if (compareVersions(release.version, base.current) <= 0) {
    return { ...base, status: 'latest' };
  }
  if (release.installerUrl) {
    return { ...base, status: 'available' };
  }
  return {
    ...base,
    status: 'latest',
    pendingInstaller: true,
    message: `源码已经到 v${release.version} 了，但 Windows 安装包还没上传；可以先去 Release 页看看`,
  };
}

function buildWebResult(base: UpdateResult, npm: FetchOutcome, npmVersion: string | null): UpdateResult {
  if (!npm.ok) {
    return { ...base, status: 'error', message: `${npm.message}（网页版以 npm 包版本为准）` };
  }
  if (!npmVersion) {
    return { ...base, status: 'error', message: 'npm registry 没返回版本号，暂时查不了' };
  }
  const status: UpdateStatus = compareVersions(npmVersion, base.current) > 0 ? 'available' : 'latest';
  return { ...base, status };
}
