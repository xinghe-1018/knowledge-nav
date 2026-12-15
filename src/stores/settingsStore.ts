import { create } from 'zustand';
import type { Settings } from '@/types';
import { zSettings } from '@/types/schemas';

/**
 * 默认参数（OUTLINE §3.2，全部做成设置项）。
 * mockMode 默认 true：无 key 也能跑通全流程，e2e 与开发不烧真 token（AGENTS.md 铁律 11）。
 */
export const DEFAULT_SETTINGS: Settings = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  apiKey: '',
  model: 'deepseek-chat',
  mockMode: true,
  candidateCount: 5,
  quizMaxQuestions: 8,
  tokenBudget: 200_000,
  theme: 'light',
  directionMaxDepth: 3,
  confidenceMode: 'elo',
  eloK: 32,
  eloKItem: 16,
  assistantProvider: '',
  assistantBaseUrl: '',
  assistantModel: '',
  assistantApiKey: '',
  showAssistantBall: true,
  updateAutoCheck: false,
  entryDirectEnabled: true,
};

export interface SettingsState extends Settings {
  /** 局部更新；越界值会被 schema 拒绝并抛错，避免脏状态进入导出文件。 */
  update: (patch: Partial<Settings>) => void;
  reset: () => void;
}

function pickSettings(state: SettingsState): Settings {
  return {
    provider: state.provider,
    baseUrl: state.baseUrl,
    apiKey: state.apiKey,
    model: state.model,
    mockMode: state.mockMode,
    candidateCount: state.candidateCount,
    quizMaxQuestions: state.quizMaxQuestions,
    tokenBudget: state.tokenBudget,
    theme: state.theme,
    directionMaxDepth: state.directionMaxDepth,
    confidenceMode: state.confidenceMode,
    eloK: state.eloK,
    eloKItem: state.eloKItem,
    assistantProvider: state.assistantProvider,
    assistantBaseUrl: state.assistantBaseUrl,
    assistantModel: state.assistantModel,
    assistantApiKey: state.assistantApiKey,
    showAssistantBall: state.showAssistantBall,
    updateAutoCheck: state.updateAutoCheck,
    entryDirectEnabled: state.entryDirectEnabled,
  };
}

export const useSettingsStore = create<SettingsState>()((set) => ({
  ...DEFAULT_SETTINGS,
  update: (patch) =>
    set((state) => {
      const parsed = zSettings.safeParse({ ...pickSettings(state), ...patch });
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}：${issue.message}`)
          .join('；');
        throw new Error(`设置不合法：${issues}`);
      }
      return parsed.data;
    }),
  reset: () => set(DEFAULT_SETTINGS),
}));

/**
 * 给非 React 代码（llmGateway / engines）读当前设置。
 * 必须只返回设置字段：getState() 里还挂着 update/reset 函数，
 * 直接拿去 structuredClone / 写 IndexedDB 会抛 DataCloneError（M4 实发）。
 */
export function getSettings(): Settings {
  return pickSettings(useSettingsStore.getState());
}
