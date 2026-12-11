import { useCallback, useState } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import type { Settings } from '@/types';

/**
 * 设置项的公共写入口（从原设置页顶部原样搬出）。
 * update 遇到越界值会抛错，这里接住并显示成行内提示；不是静默吞掉。
 */
export function useSettingsForm() {
  const settings = useSettingsStore();
  const update = useSettingsStore((state) => state.update);
  const [error, setError] = useState<string | null>(null);

  const set = useCallback(
    (patch: Partial<Settings>) => {
      try {
        update(patch);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    },
    [update],
  );

  return { settings, set, error };
}
