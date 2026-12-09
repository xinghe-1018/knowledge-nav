import { describe, expect, it } from 'vitest';
import { LLM_TASK_IDS } from '@/services/llm/tasks';
import { TASK_SPECS } from '@/services/llm/contracts';
import { buildCacheKey, stableStringify } from '@/services/llm/cache';
import { PROMPT_VERSION } from '@/lib/constants';

describe('任务契约表（OUTLINE §7.2）', () => {
  it('十一个任务全部登记（T11 方向详情，m01661）', () => {
    expect(LLM_TASK_IDS).toHaveLength(11);
    for (const id of LLM_TASK_IDS) expect(TASK_SPECS[id].id).toBe(id);
  });

  it('缓存策略与项目书一致：只有 T1/T6/T7/T8/T11 缓存', () => {
    const cacheable = LLM_TASK_IDS.filter((id) => TASK_SPECS[id].cacheable);
    expect(cacheable).toEqual(['T1', 'T6', 'T7', 'T8', 'T11']);
  });

  it('temperature：结构化任务 0.2、内容任务 0.7', () => {
    for (const id of LLM_TASK_IDS) {
      const expected = id === 'T6' || id === 'T8' ? 0.7 : id === 'T11' ? 0.3 : 0.2;
      expect(TASK_SPECS[id].temperature).toBe(expected);
    }
  });

  it('缓存键包含任务、内容键、model、promptVersion（§3.2 只用内容键）', () => {
    const a = buildCacheKey('T6', '梯度下降', 'deepseek-chat');
    expect(a).toContain('T6');
    expect(a).toContain('梯度下降');
    expect(a).toContain('deepseek-chat');
    expect(a).toContain(PROMPT_VERSION);
    expect(buildCacheKey('T6', '梯度下降', 'other-model')).not.toBe(a);
    expect(buildCacheKey('T6', '线性代数', 'deepseek-chat')).not.toBe(a);
  });

  it('stableStringify 对数组与嵌套对象稳定', () => {
    expect(stableStringify({ b: [1, { d: 2, c: 3 }], a: 'x' })).toBe('{"a":"x","b":[1,{"c":3,"d":2}]}');
    expect(stableStringify(undefined)).toBe('null');
  });
});
