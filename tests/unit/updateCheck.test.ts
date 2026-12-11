import { beforeEach, describe, expect, it } from 'vitest';
import { APP_VERSION } from '@/lib/constants';
import {
  checkUpdate,
  compareVersions,
  detectChannel,
  GITHUB_RELEASES_LATEST_URL,
  NPM_LATEST_URL,
  NPM_PACKAGE_URL,
  parseGitHubRelease,
  parseNpmLatest,
  peekCachedUpdate,
  resetUpdateCache,
} from '@/services/updateCheck';

/** 检查更新（M8.3）：全部离线，用假 fetch 拦截两个更新源，不许真联网。 */

type Route = { status: number; body: unknown } | 'network' | 'hang';

interface RequestLog {
  url: string;
  init?: RequestInit;
}

const calls: RequestLog[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeFetch(table: { github: Route; npm: Route }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    const route = url.includes('registry.npmjs.org') ? table.npm : table.github;
    if (route === 'network') throw new TypeError('Failed to fetch');
    if (route === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('The operation was aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }
    return jsonResponse(route.body, route.status);
  }) as typeof fetch;
}

function release(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v0.3.0',
    html_url: 'https://github.com/xinghe-1018/knowledge-nav/releases/tag/v0.3.0',
    published_at: '2026-12-01T08:00:00Z',
    body: '## 这一版干了什么\n\n- 设置页拆成五个分组\n- 加了检查更新',
    assets: [
      {
        name: 'knowledge-nav-0.3.0-win-x64-setup.exe',
        browser_download_url: 'https://example.com/knowledge-nav-0.3.0-win-x64-setup.exe',
        size: 88_000_000,
      },
    ],
    ...overrides,
  };
}

function npmBody(version: string): Record<string, unknown> {
  return { name: 'knowledge-nav', version };
}

beforeEach(() => {
  resetUpdateCache();
  calls.length = 0;
});

describe('compareVersions（自己实现，不引 semver）', () => {
  it('按 . 分段数值比较，而不是字符串比较', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });

  it('忽略前导 v，缺段补 0', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.1', '1.2')).toBe(1);
    expect(compareVersions('V0.4', '0.3.9')).toBe(1);
  });

  it('预发布版小于同核心的正式版，预发布之间按字典序', () => {
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-beta')).toBe(1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
    expect(compareVersions('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0);
  });

  it('非法版本号不抛错，退化成整串字典序且结果稳定', () => {
    expect(() => compareVersions('不是版本', '1.0.0')).not.toThrow();
    expect(compareVersions('abc', 'abc')).toBe(0);
    expect(compareVersions('abc', 'abd')).toBe(-1);
    expect(compareVersions('', '0.0.1')).toBe(-1);
  });
});

describe('detectChannel', () => {
  it('Electron 安装版走 desktop，浏览器走 web', () => {
    expect(detectChannel('Mozilla/5.0 ... Electron/33.0.0 Chrome/130')).toBe('desktop');
    expect(detectChannel('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36')).toBe('web');
    expect(detectChannel('')).toBe('web');
  });
});

describe('GitHub Release 解析', () => {
  it('带 win-x64 安装包资产时给出下载地址与体积', () => {
    const info = parseGitHubRelease(release());
    expect(info).not.toBeNull();
    expect(info?.version).toBe('0.3.0');
    expect(info?.tag).toBe('v0.3.0');
    expect(info?.installerUrl).toContain('win-x64-setup.exe');
    expect(info?.installerSize).toBe(88_000_000);
    expect(info?.notes).toContain('设置页拆成五个分组');
  });

  it('没有安装包资产时 installerUrl 为空（只有源码发布）', () => {
    const info = parseGitHubRelease(release({ assets: [{ name: 'source.zip', browser_download_url: 'https://example.com/source.zip' }] }));
    expect(info?.version).toBe('0.3.0');
    expect(info?.installerUrl).toBeUndefined();
  });

  it('正文截断到 600 字以内；缺字段不瞎猜', () => {
    const info = parseGitHubRelease(release({ body: 'x'.repeat(2000) }));
    expect((info?.notes ?? '').length).toBeLessThanOrEqual(601);
    expect(parseGitHubRelease({})).toBeNull();
    expect(parseGitHubRelease(null)).toBeNull();
  });

  it('npm /latest 只取 version 字符串', () => {
    expect(parseNpmLatest(npmBody('0.3.2'))).toBe('0.3.2');
    expect(parseNpmLatest({})).toBeNull();
    expect(parseNpmLatest('nope')).toBeNull();
  });
});

describe('desktop 渠道：以 GitHub Release 为准', () => {
  it('tag 更新且带安装包 → available，本轮版本以安装包为准', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: 'v9.9.9' }) }, npm: { status: 200, body: npmBody('0.3.2') } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true, now: () => 1_700_000_000_000 });
    expect(result.status).toBe('available');
    expect(result.channel).toBe('desktop');
    expect(result.current).toBe(APP_VERSION);
    expect(result.release?.version).toBe('9.9.9');
    expect(result.release?.installerUrl).toBeTruthy();
    expect(result.npmVersion).toBe('0.3.2');
    expect(calls.map((call) => call.url).sort()).toEqual([GITHUB_RELEASES_LATEST_URL, NPM_LATEST_URL].sort());
  });

  it('tag 更新但安装包还没上传 → 不报 available，明说安装包缺失', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: 'v9.9.9', assets: [] }) }, npm: { status: 200, body: npmBody('0.3.2') } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true });
    expect(result.status).toBe('latest');
    expect(result.pendingInstaller).toBe(true);
    expect(result.message).toContain('安装包');
    expect(result.release?.htmlUrl).toContain('github.com');
  });

  it('同一个版本 → latest（无 pendingInstaller）', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: `v${APP_VERSION}` }) }, npm: { status: 200, body: npmBody(APP_VERSION) } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true });
    expect(result.status).toBe('latest');
    expect(result.pendingInstaller).toBeUndefined();
  });

  it('GitHub 挂了就算 npm 正常也报错（桌面版只认 GitHub）', async () => {
    const fetchImpl = fakeFetch({ github: 'network', npm: { status: 200, body: npmBody('9.9.9') } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true });
    expect(result.status).toBe('error');
    expect(result.message).toContain('GitHub Release');
    expect(result.npmVersion).toBe('9.9.9');
  });
});

describe('web 渠道：以 npm 为准', () => {
  it('npm 版本更高 → available，GitHub 只作次要信息', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: 'v9.9.9' }) }, npm: { status: 200, body: npmBody('9.9.9') } });
    const result = await checkUpdate({ channel: 'web', fetchImpl, force: true });
    expect(result.status).toBe('available');
    expect(result.channel).toBe('web');
    expect(result.npmVersion).toBe('9.9.9');
    expect(result.release?.htmlUrl).toBeTruthy();
  });

  it('npm 不比当前新 → latest（即使 GitHub tag 更高也不用 GitHub 判断）', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: 'v9.9.9' }) }, npm: { status: 200, body: npmBody('0.0.1') } });
    const result = await checkUpdate({ channel: 'web', fetchImpl, force: true });
    expect(result.status).toBe('latest');
  });

  it('npm 挂了 → error，但仍然带上 GitHub 的 Release 信息', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release() }, npm: 'network' });
    const result = await checkUpdate({ channel: 'web', fetchImpl, force: true });
    expect(result.status).toBe('error');
    expect(result.message).toContain('npm');
    expect(result.release?.version).toBe('0.3.0');
  });
});

describe('失败路径：一律落成 error，绝不抛未捕获错误', () => {
  it('网络不可达 → error + 可读提示', async () => {
    const fetchImpl = fakeFetch({ github: 'network', npm: 'network' });
    const result = await checkUpdate({ channel: 'web', fetchImpl, force: true });
    expect(result.status).toBe('error');
    expect(result.message).toContain('网络不可达');
  });

  it('GitHub 限流 403 → error 说明限流', async () => {
    const fetchImpl = fakeFetch({ github: { status: 403, body: { message: 'API rate limit exceeded' } }, npm: { status: 200, body: npmBody('0.3.2') } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true });
    expect(result.status).toBe('error');
    expect(result.message).toContain('限流');
  });

  it('8 秒超时（测试里加快到 20ms）→ error 说明超时，不挂死', async () => {
    const fetchImpl = fakeFetch({ github: 'hang', npm: 'hang' });
    const started = Date.now();
    const result = await checkUpdate({ channel: 'web', fetchImpl, force: true, timeoutMs: 20 });
    expect(result.status).toBe('error');
    expect(result.message).toContain('超时');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('10 分钟节流与 force', () => {
  it('10 分钟内重复检查直接用缓存，不再发请求', async () => {
    let clock = 1_700_000_000_000;
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: `v${APP_VERSION}` }) }, npm: { status: 200, body: npmBody(APP_VERSION) } });
    const first = await checkUpdate({ channel: 'desktop', fetchImpl, now: () => clock });
    expect(first.status).toBe('latest');
    expect(calls).toHaveLength(2);

    clock += 60_000;
    const second = await checkUpdate({ channel: 'desktop', fetchImpl, now: () => clock });
    expect(second.status).toBe('latest');
    expect(calls).toHaveLength(2);
    expect(peekCachedUpdate()?.status).toBe('latest');
  });

  it('超过 10 分钟会重新请求；force 立即跳过节流', async () => {
    let clock = 1_700_000_000_000;
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: `v${APP_VERSION}` }) }, npm: { status: 200, body: npmBody(APP_VERSION) } });
    await checkUpdate({ channel: 'desktop', fetchImpl, now: () => clock });
    expect(calls).toHaveLength(2);

    clock += 11 * 60_000;
    await checkUpdate({ channel: 'desktop', fetchImpl, now: () => clock });
    expect(calls).toHaveLength(4);

    await checkUpdate({ channel: 'desktop', fetchImpl, now: () => clock, force: true });
    expect(calls).toHaveLength(6);
  });
});

describe('隐私：请求与结果都不带用户数据', () => {
  it('只请求两个固定公开地址、只带 accept 头，没有 Authorization / apiKey', async () => {
    const fetchImpl = fakeFetch({ github: { status: 200, body: release({ tag_name: 'v9.9.9' }) }, npm: { status: 200, body: npmBody('9.9.9') } });
    const result = await checkUpdate({ channel: 'desktop', fetchImpl, force: true });

    expect(calls.map((call) => call.url).sort()).toEqual([GITHUB_RELEASES_LATEST_URL, NPM_LATEST_URL].sort());
    for (const call of calls) {
      const headers = (call.init?.headers ?? {}) as Record<string, string>;
      expect(Object.keys(headers).map((key) => key.toLowerCase())).toEqual(['accept']);
    }

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('apiKey');
    expect(serialized).not.toContain('sk-');
    expect(NPM_PACKAGE_URL).toBe('https://www.npmjs.com/package/knowledge-nav');
  });
});
