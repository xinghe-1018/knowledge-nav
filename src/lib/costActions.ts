export type CostActionGroupId = 'measure' | 'generate' | 'extend' | 'other';

export interface CostActionGroup {
  id: CostActionGroupId;
  label: string;
  description: string;
}

/** 成本表按用户当时要做的事分组；内部 T 编号只用来查账，不直接出现在主表。 */
export const COST_ACTION_GROUPS: CostActionGroup[] = [
  { id: 'measure', label: '测量 · 摸清我会什么', description: '选方向、整理自述、出题和判分。' },
  { id: 'generate', label: '生成 · 请它讲懂一个知识点', description: '挑下一个知识点、生成讲解、检查质量。' },
  { id: 'extend', label: '延伸 · 查术语与继续追问', description: '解释术语，或向学习助手继续追问。' },
];

const METADATA: Record<string, { label: string; group: CostActionGroupId }> = {
  T1: { label: '把方向拆成具体主题', group: 'measure' },
  T2: { label: '从自述里找出概念', group: 'measure' },
  T3: { label: '出下一道测量题', group: 'measure' },
  T4: { label: '批改这道简答', group: 'measure' },
  T11: { label: '写这个方向的简介', group: 'measure' },
  T5: { label: '推荐下一批要学的概念', group: 'generate' },
  T6: { label: '写这个知识点的正文', group: 'generate' },
  T9: { label: '核对两个概念是不是同一个', group: 'generate' },
  T10: { label: '自检这份讲解', group: 'generate' },
  T7: { label: '速览一个术语', group: 'extend' },
  T8: { label: '详细解释一个术语', group: 'extend' },
  T12: { label: '回答学习助手的追问', group: 'extend' },
};

export function costActionOf(task: string): { label: string; group: CostActionGroupId } {
  return METADATA[task] ?? { label: '其他操作（' + task + '）', group: 'other' };
}

export function costActionGroup(groupId: CostActionGroupId): CostActionGroup {
  return COST_ACTION_GROUPS.find((group) => group.id === groupId) ?? {
    id: 'other',
    label: '其他 · 未识别的新任务',
    description: '新的操作类型；次数和花费仍照常记在这里。',
  };
}
