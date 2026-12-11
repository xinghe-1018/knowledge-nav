/** LLM 任务编号（OUTLINE §7.2）。 */
export const LLM_TASK_IDS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'] as const;

export type LlmTaskId = (typeof LLM_TASK_IDS)[number];
