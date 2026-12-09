import { describe, expect, it } from 'vitest';
import { shouldApplyLocalPreset, zLocalConfig } from '@/services/localPreset';

describe('本机预置守卫（自动化/已配置/显式跳过都不灌）', () => {
  it('webdriver=true（e2e/截图）跳过', () => {
    expect(shouldApplyLocalPreset({ apiKey: '' }, { webdriver: true, search: '' })).toBe(false);
  });
  it('?nopreset=1 跳过', () => {
    expect(shouldApplyLocalPreset({ apiKey: '' }, { webdriver: false, search: '?nopreset=1' })).toBe(false);
    expect(shouldApplyLocalPreset({ apiKey: '' }, { webdriver: false, search: '?x=1&nopreset=1' })).toBe(false);
  });
  it('已配置密钥不覆盖用户设置', () => {
    expect(shouldApplyLocalPreset({ apiKey: 'sk-mine' }, { webdriver: false, search: '' })).toBe(false);
  });
  it('未配置 + 正常浏览器才应用', () => {
    expect(shouldApplyLocalPreset({ apiKey: '' }, { webdriver: false, search: '' })).toBe(true);
    expect(shouldApplyLocalPreset({ apiKey: '   ' }, { webdriver: false, search: '' })).toBe(true);
  });
});

describe('zLocalConfig 形状', () => {
  const good = { provider: 'qwen-token-plan', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', model: 'qwen4-max', apiKey: 'sk-x', mockMode: false };
  it('合法形状通过', () => {
    expect(zLocalConfig.safeParse(good).success).toBe(true);
    expect(zLocalConfig.safeParse({ ...good, mockMode: undefined }).success).toBe(true);
  });
  it('缺密钥/坏 URL/空 model 拒绝', () => {
    expect(zLocalConfig.safeParse({ ...good, apiKey: '' }).success).toBe(false);
    expect(zLocalConfig.safeParse({ ...good, baseUrl: 'not-a-url' }).success).toBe(false);
    expect(zLocalConfig.safeParse({ ...good, model: '' }).success).toBe(false);
  });
});