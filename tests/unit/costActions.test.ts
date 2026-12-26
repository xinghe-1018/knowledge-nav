import { describe, expect, it } from 'vitest';
import { TASK_LABELS } from '@/services/llm/contracts';
import { COST_ACTION_GROUPS, costActionGroup, costActionOf } from '@/lib/costActions';

describe('成本页动作分组', () => {
  it('每个真实任务都有具体动作名和一个测量、生成或延伸分组', () => {
    const labels = new Set<string>();
    for (const task of Object.keys(TASK_LABELS)) {
      const action = costActionOf(task);
      expect(action.group).not.toBe('other');
      expect(action.label).not.toMatch(/^T\d+/);
      expect(action.label).not.toBe(TASK_LABELS[task as keyof typeof TASK_LABELS]);
      labels.add(action.label);
    }
    expect(labels.size).toBe(Object.keys(TASK_LABELS).length);
    expect(COST_ACTION_GROUPS.map((group) => group.id)).toEqual(['measure', 'generate', 'extend']);
  });

  it('未知的新任务保留真实账目，并落到其他组', () => {
    expect(costActionOf('T99')).toEqual({ label: '其他操作（T99）', group: 'other' });
    expect(costActionGroup('other').label).toBe('其他 · 未识别的新任务');
  });

  it('分组自带一行说明，解释这里记的是哪类操作', () => {
    for (const group of COST_ACTION_GROUPS) {
      expect(group.label.length).toBeGreaterThan(4);
      expect(group.description.length).toBeGreaterThan(6);
    }
  });
});
