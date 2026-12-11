import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '@/lib/constants';

/**
 * 版本号单一来源（M8.3）：constants 里曾经写死 '0.1.0'，而 package.json 已经是 0.3.2，
 * 导致导出的 ExportBundle.appVersion 一直是错的。现在构建期由 vite define 注入，这里守住。
 */
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

describe('APP_VERSION', () => {
  it('等于 package.json.version（唯一来源，不再写死）', () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  it('不是兜底值 0.0.0-dev，也不是历史的假值 0.1.0', () => {
    expect(APP_VERSION).not.toBe('0.0.0-dev');
    expect(APP_VERSION).not.toBe('0.1.0');
  });

  it('形如 x.y.z 的纯数字三段，无 v 前缀', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
