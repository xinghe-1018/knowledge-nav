import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';

describe('settingsStore 默认参数（OUTLINE §3.2）', () => {
  beforeEach(() => {
    useSettingsStore.getState().reset();
  });

  it('默认值符合项目书', () => {
    const state = useSettingsStore.getState();
    expect(state.baseUrl).toBe('https://api.deepseek.com');
    expect(state.model).toBe('deepseek-chat');
    expect(state.mockMode).toBe(true);
    expect(state.candidateCount).toBe(5);
    expect(state.quizMaxQuestions).toBe(8);
    expect(state.tokenBudget).toBe(200_000);
    expect(state.theme).toBe('light');
    expect(state.apiKey).toBe('');
  });

  it('update 只改传入字段；reset 恢复默认', () => {
    useSettingsStore.getState().update({ mockMode: false, candidateCount: 3 });
    expect(useSettingsStore.getState().mockMode).toBe(false);
    expect(useSettingsStore.getState().candidateCount).toBe(3);
    expect(useSettingsStore.getState().model).toBe(DEFAULT_SETTINGS.model);

    useSettingsStore.getState().reset();
    expect(useSettingsStore.getState().candidateCount).toBe(5);
  });
});
