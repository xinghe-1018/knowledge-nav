import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canPickDirectory,
  canPickSaveFile,
  chooseDefaultDirectory,
  clearDefaultDirectory,
  getDefaultDirectory,
  saveBlob,
} from '@/services/fileTarget';

/**
 * 保存位置（m03170）：核心契约是「有默认文件夹就写进去，没有/不支持/没授权就退回浏览器下载」。
 * node 环境没有 window / indexedDB / File System Access，正好覆盖降级分支。
 */
describe('fileTarget：没有浏览器文件 API 时全部退回下载', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('node 环境里两个 picker 都判为不可用', () => {
    expect(canPickSaveFile()).toBe(false);
    expect(canPickDirectory()).toBe(false);
  });

  it('没有默认文件夹时读取返回 null，清除不抛错，选择返回 null', async () => {
    await expect(getDefaultDirectory()).resolves.toBeNull();
    await expect(clearDefaultDirectory()).resolves.toBeUndefined();
    await expect(chooseDefaultDirectory()).resolves.toBeNull();
  });

  it('saveBlob 没有默认文件夹 → 走 <a download>，回执 where=download', async () => {
    const anchor = { click: vi.fn(), remove: vi.fn(), href: '', download: '', rel: '' };
    vi.stubGlobal('window', { setTimeout: (run: () => void) => setTimeout(run, 0) });
    vi.stubGlobal('document', { createElement: () => anchor, body: { appendChild: vi.fn() } });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = (): string => 'blob:mock';
      static revokeObjectURL = (): void => undefined;
    });

    const result = await saveBlob(new Blob(['{}'], { type: 'application/json' }), 'kn.json');
    expect(result).toEqual({ where: 'download', target: 'kn.json' });
    expect(anchor.download).toBe('kn.json');
    expect(anchor.click).toHaveBeenCalledTimes(1);
  });
});
