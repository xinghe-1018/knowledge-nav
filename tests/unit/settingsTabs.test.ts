import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS_TAB,
  SETTINGS_TABS,
  hashForTab,
  nextTabId,
  tabFromHash,
  type SettingsTabId,
} from '@/components/settings/tabs';

/** M8.2 设置页 tab 的纯逻辑：hash 解析、hash 生成、键盘循环。UI 本身由 e2e 覆盖。 */
describe('设置页 tab（M8.2）', () => {
  it('五个分组，默认「模型」，id 不重复', () => {
    expect(SETTINGS_TABS.map((tab) => tab.id)).toEqual(['model', 'learn', 'data', 'cost', 'about']);
    expect(DEFAULT_SETTINGS_TAB).toBe('model');
    expect(new Set(SETTINGS_TABS.map((tab) => tab.id)).size).toBe(SETTINGS_TABS.length);
    for (const tab of SETTINGS_TABS) expect(tab.label.length).toBeGreaterThan(0);
  });

  it('tabFromHash 认 #learn/#data/#cost/#about 与前导 # 缺失、大小写混写', () => {
    const table: Array<[string, SettingsTabId | null]> = [
      ['#model', 'model'],
      ['#learn', 'learn'],
      ['#data', 'data'],
      ['#cost', 'cost'],
      ['#about', 'about'],
      ['#LEARN', 'learn'],
      ['learn', 'learn'],
      ['#unknown', null],
      ['', null],
      ['#', null],
      ['#learn/extra', null],
    ];
    for (const [hash, expected] of table) expect(tabFromHash(hash), hash).toBe(expected);
  });

  it('hashForTab：默认「模型」不写 hash，/settings 保持干净', () => {
    expect(hashForTab('model')).toBe('');
    expect(hashForTab('learn')).toBe('#learn');
    expect(hashForTab('data')).toBe('#data');
    expect(hashForTab('cost')).toBe('#cost');
    expect(hashForTab('about')).toBe('#about');
  });

  it('hashForTab 与 tabFromHash 互逆（默认 tab 的空 hash 落回 model）', () => {
    for (const tab of SETTINGS_TABS) {
      const hash = hashForTab(tab.id);
      expect(tabFromHash(hash) ?? DEFAULT_SETTINGS_TAB).toBe(tab.id);
    }
  });

  it('← → 循环切换，Home / End 到首尾', () => {
    expect(nextTabId('model', 'ArrowRight')).toBe('learn');
    expect(nextTabId('learn', 'ArrowRight')).toBe('data');
    expect(nextTabId('about', 'ArrowRight')).toBe('model');
    expect(nextTabId('model', 'ArrowLeft')).toBe('about');
    expect(nextTabId('data', 'ArrowLeft')).toBe('learn');
    expect(nextTabId('cost', 'Home')).toBe('model');
    expect(nextTabId('model', 'End')).toBe('about');
    expect(nextTabId('learn', 'Home')).toBe('model');
  });
});
