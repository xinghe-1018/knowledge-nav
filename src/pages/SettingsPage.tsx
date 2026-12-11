import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Icon } from '@/components/ui/Icon';
import { ModelCard } from '@/components/settings/ModelCard';
import { LearnCard } from '@/components/settings/LearnCard';
import { DataCard } from '@/components/settings/DataCard';
import { CostCard } from '@/components/settings/CostCard';
import { AboutCard } from '@/components/settings/AboutCard';
import {
  DEFAULT_SETTINGS_TAB,
  SETTINGS_TABS,
  hashForTab,
  nextTabId,
  tabFromHash,
  type SettingsTabId,
} from '@/components/settings/tabs';

/**
 * 设置页（§9.7，M8.2）：五个分组各自一屏，顶部胶囊 tab 切换。
 * 默认「模型」；分组写进 URL hash（#learn / #data …）——刷新保持、可深链，
 * 但 hash 只是页面内定位，不压视图栈（H6：回退只退视图）。
 * 内容与行为与旧版四张全展开卡片完全一致，只是折叠进 tab；键盘 ← → Home End 可切换。
 */
export function SettingsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [tab, setTab] = useState<SettingsTabId>(() => tabFromHash(location.hash) ?? DEFAULT_SETTINGS_TAB);
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const pendingFocus = useRef(false);

  // hash → tab：外链深链、浏览器前进后退都同步回来（默认分组不写 hash，/settings 就是「模型」）。
  useEffect(() => {
    const next = tabFromHash(location.hash) ?? DEFAULT_SETTINGS_TAB;
    setTab((prev) => (prev === next ? prev : next));
  }, [location.hash]);

  // 键盘切换后把焦点送到新 tab 上（tablist 的标准做法：焦点跟着选中走）。
  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    tabRefs.current[tab]?.focus();
  }, [tab]);

  const selectTab = useCallback(
    (id: SettingsTabId) => {
      setTab(id);
      navigate({ pathname: location.pathname, search: location.search, hash: hashForTab(id) }, { replace: true });
    },
    [location.pathname, location.search, navigate],
  );

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextTabId(tab, event.key);
    if (next === null) return;
    event.preventDefault();
    pendingFocus.current = true;
    selectTab(next);
  };

  return (
    <div>
      <PageHeader
        eyebrow="配置"
        title="设置"
        subtitle="模型、学习参数、数据、成本与版本。所有设置仅存本机；导出文件只含学习数据，不含设置与 apiKey。"
      />

      <div role="tablist" aria-label="设置分组" className="mb-5 flex flex-wrap gap-2">
        {SETTINGS_TABS.map((item) => {
          const selected = item.id === tab;
          return (
            <button
              key={item.id}
              ref={(node) => { tabRefs.current[item.id] = node; }}
              type="button"
              role="tab"
              id={'tab-' + item.id}
              aria-selected={selected}
              aria-controls={'panel-' + item.id}
              tabIndex={selected ? 0 : -1}
              title={item.hint}
              onClick={() => selectTab(item.id)}
              onKeyDown={onTabKeyDown}
              className={[
                'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition-colors duration-150',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                selected
                  ? 'border-accent bg-accent text-surface shadow-card'
                  : 'border-line bg-surface text-ink-soft hover:border-accent/50 hover:text-ink',
              ].join(' ')}
            >
              <Icon name={item.icon} size={14} />
              {item.label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={'panel-' + tab}
        aria-labelledby={'tab-' + tab}
        tabIndex={0}
        className="mx-auto w-full max-w-2xl rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        {tab === 'model' ? <ModelCard /> : null}
        {tab === 'learn' ? <LearnCard /> : null}
        {tab === 'data' ? <DataCard /> : null}
        {tab === 'cost' ? <CostCard /> : null}
        {tab === 'about' ? <AboutCard /> : null}
      </div>
    </div>
  );
}
