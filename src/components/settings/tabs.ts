import type { IconName } from '@/components/ui/Icon';

/**
 * 设置页分组（M8.2）。
 *
 * 五个 tab 各有明确职责，默认落在「模型」——绝大多数人进设置是为了换 key / 模型，
 * 学习参数、数据、成本、关于都是低频动作，不该一进来就铺满一屏。
 *
 * hash 规则：默认 tab（model）**不写 hash**，保持 URL 是干净的 /settings（旧书签、e2e 断言都不受影响）；
 * 其余 tab 写 #learn / #data / #cost / #about，刷新、深链、收藏都能回到同一组。
 */
export type SettingsTabId = 'model' | 'learn' | 'data' | 'cost' | 'about';

export interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  icon: IconName;
  /** 一句话说明这组里有什么（tab 的 title 提示）。 */
  hint: string;
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  { id: 'model', label: '模型', icon: 'settings', hint: '厂商 / 端点 / 密钥 / 默认模型' },
  { id: 'learn', label: '学习', icon: 'gauge', hint: '候选数 / 题量 / 深度 / 主题 / 高级参数' },
  { id: 'data', label: '数据', icon: 'chest', hint: '导入导出 / 保存位置 / 清空 / 备份' },
  { id: 'cost', label: '成本', icon: 'scroll', hint: 'token 累计 / 缓存 / 调用明细' },
  { id: 'about', label: '关于', icon: 'info', hint: '版本 / 检查更新 / 应用说明' },
];

export const DEFAULT_SETTINGS_TAB: SettingsTabId = 'model';

const TAB_IDS = SETTINGS_TABS.map((tab) => tab.id);

function normalizeHash(hash: string): string {
  return hash.replace(/^#/, '').toLowerCase();
}

/** 从 location.hash 认 tab；认不出（空 / 旧链接 / 手敲错）返回 null，由调用方落回默认 tab。 */
export function tabFromHash(hash: string): SettingsTabId | null {
  const id = normalizeHash(hash);
  return TAB_IDS.find((tabId) => tabId === id) ?? null;
}

/** tab → 写进 URL 的 hash；默认 tab 返回空串（干净的 /settings）。 */
export function hashForTab(id: SettingsTabId): string {
  return id === DEFAULT_SETTINGS_TAB ? '' : '#' + id;
}

/** 键盘切换：← → 循环，Home / End 到首尾；其余键返回 null（交给浏览器原生行为，比如 Tab 离开）。 */
export function nextTabId(current: SettingsTabId, key: string): SettingsTabId | null {
  const index = TAB_IDS.indexOf(current);
  if (key === 'Home') return TAB_IDS[0];
  if (key === 'End') return TAB_IDS[TAB_IDS.length - 1];
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  const offset = key === 'ArrowRight' ? 1 : -1;
  return TAB_IDS[(index + offset + TAB_IDS.length) % TAB_IDS.length];
}
