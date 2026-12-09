import { beforeEach, describe, expect, it } from 'vitest';
import { PROVIDER_PRESETS, getProviderPreset, applyProviderPreset } from '@/lib/providers';
import { zExportedSettings, zSettings } from '@/types/schemas';
import { toExportedSettings } from '@/types/factories';
import { DEFAULT_SETTINGS, getSettings, useSettingsStore } from '@/stores/settingsStore';

const EXPECTED_IDS = ['deepseek', 'openai', 'moonshot', 'zhipu', 'qwen', 'qwen-token-plan', 'siliconflow', 'ollama', 'custom'];

describe('厂商预设表（src/lib/providers.ts）', () => {
  it('9 个预设齐全、id 唯一、label/hint 非空', () => {
    expect(PROVIDER_PRESETS.map((p) => p.id)).toEqual(EXPECTED_IDS);
    expect(new Set(PROVIDER_PRESETS.map((p) => p.id)).size).toBe(PROVIDER_PRESETS.length);
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.hint.length).toBeGreaterThan(0);
    }
  });

  it('非 custom 预设必有 baseUrl/model；custom 留空（保留当前值）', () => {
    for (const preset of PROVIDER_PRESETS) {
      if (preset.id === 'custom') {
        expect(preset.baseUrl).toBe('');
        expect(preset.model).toBe('');
      } else {
        expect(preset.baseUrl.length).toBeGreaterThan(0);
        expect(preset.model.length).toBeGreaterThan(0);
      }
    }
  });

  it('各预设 baseUrl/model 与约定值一致', () => {
    const expected: Record<string, [string, string]> = {
      deepseek: ['https://api.deepseek.com', 'deepseek-chat'],
      openai: ['https://api.openai.com/v1', 'gpt-4o-mini'],
      moonshot: ['https://api.moonshot.cn/v1', 'moonshot-v1-8k'],
      zhipu: ['https://open.bigmodel.cn/api/paas/v4', 'glm-4-flash'],
      qwen: ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
      'qwen-token-plan': ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'qwen4-max'],
      siliconflow: ['https://api.siliconflow.cn/v1', 'deepseek-ai/DeepSeek-V3'],
      ollama: ['http://localhost:11434/v1', 'qwen2.5:7b'],
    };
    for (const [id, [baseUrl, model]] of Object.entries(expected)) {
      const preset = getProviderPreset(id);
      expect(preset.baseUrl).toBe(baseUrl);
      expect(preset.model).toBe(model);
    }
  });

  it('baseUrl 以 /v1 结尾，已知例外：deepseek（无后缀）与 zhipu（/v4）', () => {
    for (const preset of PROVIDER_PRESETS) {
      if (preset.id === 'custom') continue;
      if (preset.id === 'deepseek') {
        expect(preset.baseUrl).toBe('https://api.deepseek.com');
      } else if (preset.id === 'zhipu') {
        expect(preset.baseUrl.endsWith('/v4')).toBe(true);
      } else {
        expect(preset.baseUrl.endsWith('/v1')).toBe(true);
      }
    }
  });

  it('getProviderPreset：未知 id / 空串兜底 custom', () => {
    expect(getProviderPreset('no-such-provider').id).toBe('custom');
    expect(getProviderPreset('').id).toBe('custom');
    expect(getProviderPreset('custom').id).toBe('custom');
    expect(getProviderPreset('openai').id).toBe('openai');
  });
});

describe('applyProviderPreset（选预设填充纯函数）', () => {
  it('非 custom：记录 provider 并预填 baseUrl/model', () => {
    expect(applyProviderPreset('openai')).toEqual({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    });
    expect(applyProviderPreset('ollama')).toEqual({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
    });
  });

  it('custom / 未知 id：只记录 provider，不覆盖当前值', () => {
    expect(applyProviderPreset('custom')).toEqual({ provider: 'custom' });
    expect(applyProviderPreset('nope')).toEqual({ provider: 'custom' });
  });
});

describe('provider 字段的 schema 容忍（旧导出 / 旧 localStorage）', () => {
  beforeEach(() => {
    useSettingsStore.getState().reset();
  });

  it('DEFAULT_SETTINGS.provider 默认 deepseek', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('deepseek');
    expect(getSettings().provider).toBe('deepseek');
  });

  it('zSettings / zExportedSettings 缺 provider 时兜底 deepseek', () => {
    const legacySettings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    delete legacySettings.provider;
    expect(zSettings.parse(legacySettings).provider).toBe('deepseek');

    const legacyExported: Record<string, unknown> = toExportedSettings(DEFAULT_SETTINGS);
    delete legacyExported.provider;
    expect(zExportedSettings.parse(legacyExported).provider).toBe('deepseek');
  });

  it('镜像读取路径 zSettings.partial() 容忍不含 provider 的旧镜像', () => {
    const parsed = zSettings.partial().safeParse({ theme: 'dark', baseUrl: 'https://api.deepseek.com' });
    expect(parsed.success).toBe(true);
  });

  it('导出设置带 provider 且绝不含 apiKey（铁律 5）', () => {
    const exported = toExportedSettings({ ...DEFAULT_SETTINGS, provider: 'openai', apiKey: 'sk-secret' });
    expect(exported.provider).toBe('openai');
    expect('apiKey' in exported).toBe(false);
    expect(zExportedSettings.parse(exported).provider).toBe('openai');
  });

  it('store update / 镜像写入路径带上 provider；reset 恢复默认', () => {
    useSettingsStore.getState().update({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' });
    expect(getSettings().provider).toBe('openai');
    // autoSave.writeSettingsMirror 正是这个形状：zSettings.parse 后剥 apiKey
    const { apiKey: _apiKey, ...mirror } = zSettings.parse(getSettings());
    void _apiKey;
    expect(mirror.provider).toBe('openai');
    expect('apiKey' in mirror).toBe(false);
    useSettingsStore.getState().reset();
    expect(getSettings().provider).toBe('deepseek');
  });
});
