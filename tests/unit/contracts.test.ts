import { describe, expect, it } from 'vitest';
import { LLM_TASK_IDS } from '@/services/llm/tasks';
import { TASK_SPECS, zT1Input } from '@/services/llm/contracts';
import { buildCacheKey, stableStringify } from '@/services/llm/cache';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { PROMPT_VERSION } from '@/lib/constants';
import type { T1Input, T1Output } from '@/services/llm/contracts';

describe('任务契约表（OUTLINE §7.2）', () => {
  it('十二个任务全部登记（T11 方向详情 m01661 / T12 随身问答 m00337）', () => {
    expect(LLM_TASK_IDS).toHaveLength(12);
    for (const id of LLM_TASK_IDS) expect(TASK_SPECS[id].id).toBe(id);
  });

  it('缓存策略：T1/T6/T7/T8/T10/T11 缓存（T10 只按内容/结果确定性重放，T12 随身问答不缓存）', () => {
    const cacheable = LLM_TASK_IDS.filter((id) => TASK_SPECS[id].cacheable);
    expect(cacheable).toEqual(['T1', 'T6', 'T7', 'T8', 'T10', 'T11']);
  });

  it('temperature：结构化任务 0.2、内容任务 0.7、随身问答 0.5', () => {
    for (const id of LLM_TASK_IDS) {
      const expected = id === 'T6' || id === 'T8' ? 0.7 : id === 'T11' ? 0.3 : id === 'T12' ? 0.5 : 0.2;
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

/* ─────────────── M10.4 换一批：T1 契约扩展（OUTLINE-M10 §3.4.1） ─────────────── */

function t1Output(labels: string[]): T1Output {
  return {
    subDirections: labels.map((label) => ({ label, canonicalKey: canonicalKeyOf(label), summary: label + ' 的简介', granularity: 1 as const })),
    leaf: false,
  };
}

const SIX_LABELS = ['监督学习', '无监督学习', '强化学习', '半监督学习', '迁移学习', '联邦学习'];

function validateT1(input: T1Input, output: T1Output): string | null {
  const validate = TASK_SPECS.T1.validateOutput;
  if (!validate) throw new Error('T1 必须登记 validateOutput');
  return validate(input, output);
}

describe('T1 换一批契约（M10.4 §3.4）', () => {
  it('zT1Input 的 excludeLabels / refreshIndex 有默认值（旧调用零改动）', () => {
    const parsed = zT1Input.parse({ direction: '机器学习' });
    expect(parsed.excludeLabels).toEqual([]);
    expect(parsed.refreshIndex).toBe(0);
  });

  it('refreshIndex 越界被挡：负数与 >20 都拒绝', () => {
    expect(zT1Input.safeParse({ direction: '机器学习', refreshIndex: -1 }).success).toBe(false);
    expect(zT1Input.safeParse({ direction: '机器学习', refreshIndex: 21 }).success).toBe(false);
    expect(zT1Input.safeParse({ direction: '机器学习', refreshIndex: 20 }).success).toBe(true);
  });

  it('excludeLabels 必须避开：命中排除清单 → 校验失败并说明原因（镜像 validateT5）', () => {
    const error = validateT1(
      { direction: '机器学习', excludeLabels: ['监督学习'], refreshIndex: 1 },
      t1Output(SIX_LABELS),
    );
    expect(error).toContain('排除清单');
    expect(error).toContain('监督学习');
  });

  it('排除清单按归一化比对：写法差异（空格/大小写）也算命中', () => {
    const error = validateT1(
      { direction: '机器学习', excludeLabels: [' 监督学习 '] },
      t1Output(SIX_LABELS),
    );
    expect(error).toContain('监督学习');
  });

  it('excludeLabels 为空时完全空转（首批行为与施工前一致）', () => {
    expect(validateT1({ direction: '机器学习' }, t1Output(SIX_LABELS))).toBeNull();
    expect(validateT1({ direction: '机器学习', excludeLabels: [] }, t1Output(SIX_LABELS))).toBeNull();
  });

  it('没命中排除清单就通过（换一批正常结果）', () => {
    expect(
      validateT1({ direction: '机器学习', excludeLabels: ['监督学习'], refreshIndex: 1 }, t1Output(SIX_LABELS.slice(1))),
    ).toBeNull();
  });

  it('排除校验不放过既有护栏：深度到顶仍必须 leaf（§6.7 不被新分支绕过）', () => {
    const error = validateT1({ direction: '机器学习', depth: 3, maxDepth: 3, excludeLabels: ['监督学习'] }, t1Output(SIX_LABELS));
    expect(error).toContain('深度上限');
  });

  it('T1 prompt 的提示词版本已 bump（换批改变 prompt → 旧缓存必须失效）', () => {
    expect(PROMPT_VERSION).toBe('m10-1');
  });
});
