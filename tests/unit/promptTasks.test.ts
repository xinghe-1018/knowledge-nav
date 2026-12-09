import { describe, expect, it } from 'vitest';
import type { TaskPromptSpec } from '@/services/llm/prompts/tasks';
import type { LlmTaskId } from '@/services/llm/tasks';
import { CONTENT_TASK_PROMPTS } from '@/services/llm/prompts/tasksContent';

/** 取 spec 并断言存在（Partial<Record> 索引可能 undefined，测试里直接失败更清楚）。 */
function specOf(task: LlmTaskId): TaskPromptSpec {
  const spec = CONTENT_TASK_PROMPTS[task];
  if (spec === undefined) throw new Error('CONTENT_TASK_PROMPTS 缺少 ' + task);
  return spec;
}

const T5_INPUT = {
  node: {
    label: '梯度下降',
    canonicalKey: '梯度下降',
    summary: '沿负梯度方向更新参数的一阶优化算法',
    granularity: 2,
  },
  masterySummary: '对学习率一知半解，容易与随机梯度下降混淆',
  excludeLabels: ['反向传播', '学习率', 'Adam'],
  count: 5,
  mix: { vertical: 2, horizontal: 2, wildcard: 1 },
};

const T6_INPUT = {
  label: '梯度下降',
  canonicalKey: '梯度下降',
  granularity: 2,
  parentPath: ['计算机', '人工智能', '机器学习'],
  userState: { mastery: 'blurry', exposure: 'seen' },
  corrections: ['学习率不是梯度', '梯度下降不保证全局最优'],
};

const T7_INPUT = {
  termKey: '链式法则',
  label: '链式法则',
  context: '梯度下降求导时用到链式法则，把复合函数逐层展开。',
};

const T8_INPUT = {
  termKey: '链式法则',
  label: '链式法则',
  context: '梯度下降求导时用到链式法则，把复合函数逐层展开。',
};

const T9_INPUT = {
  newLabels: ['梯度下降法', 'SVM'],
  existingNodes: [
    { label: '梯度下降', canonicalKey: '梯度下降', summary: '一阶优化算法' },
    { label: '支持向量机', canonicalKey: '支持向量机' },
  ],
};

const T10_INPUT = {
  markdown: '# 梯度下降\n梯度下降一定收敛到全局最优。',
  confidence: 'low',
  disputed: true,
  sources: [{ title: '深度学习', type: 'textbook' }],
};

const SAMPLES: Record<string, unknown> = {
  T5: T5_INPUT,
  T6: T6_INPUT,
  T7: T7_INPUT,
  T8: T8_INPUT,
  T9: T9_INPUT,
  T10: T10_INPUT,
};

describe('CONTENT_TASK_PROMPTS 覆盖范围', () => {
  it('只包含 T5–T11，不越权覆盖 T1–T4', () => {
    expect(Object.keys(CONTENT_TASK_PROMPTS).sort()).toEqual(['T10', 'T11', 'T5', 'T6', 'T7', 'T8', 'T9']);
    expect(CONTENT_TASK_PROMPTS.T1).toBeUndefined();
    expect(CONTENT_TASK_PROMPTS.T4).toBeUndefined();
  });

  it('每个任务都有中文 system，且 render 是确定性拼接', () => {
    const tasks: LlmTaskId[] = ['T5', 'T6', 'T7', 'T8', 'T9', 'T10'];
    for (const task of tasks) {
      const spec = specOf(task);
      expect(spec.system.length).toBeGreaterThan(200);
      expect(spec.system).toContain('硬规则');
      const sample = SAMPLES[task];
      expect(spec.render(sample)).toBe(spec.render(sample));
      // 与已有 prompts.test.ts 的兜底断言兼容：合并进 TASK_PROMPTS 后旧的字符串断言仍成立。
      expect(spec.render(sample)).toContain('请输出符合任务 schema 的 JSON');
      expect(spec.render(sample)).toContain('输入 JSON');
    }
  });
});

describe('T5 候选 prompt', () => {
  it('render 列出 excludeLabels 的每一个 label 与配比', () => {
    const user = specOf('T5').render(T5_INPUT);
    for (const label of T5_INPUT.excludeLabels) expect(user).toContain(label);
    expect(user).toContain('excludeLabels');
    expect(user).toContain('恰好 5 个');
    expect(user).toContain('vertical 2 个');
    expect(user).toContain('horizontal 2 个');
    expect(user).toContain('wildcard 1 个');
    expect(user).toContain('对学习率一知半解，容易与随机梯度下降混淆');
  });

  it('system 写明排除清单归一化与 canonicalKey 规则', () => {
    const spec = specOf('T5');
    expect(spec.system).toContain('excludeLabels');
    expect(spec.system).toContain('归一化');
    expect(spec.system).toContain('cplusplus');
    expect(spec.system).toContain('csharp');
    // 禁止「label + 通用后缀」拼造是 §6.7 的全项目红线，必须写进 system。
    expect(spec.system).toContain('拼造');
    expect(spec.system).toContain('reason');
  });

  it('没有 mix 时按 count 推出配比', () => {
    const user = specOf('T5').render({
      node: { label: '卷积', canonicalKey: '卷积', granularity: 2 },
      masterySummary: '',
      excludeLabels: [],
      count: 5,
    });
    expect(user).toContain('（无，这是该节点的首批候选）');
    expect(user).toContain('恰好 5 个');
  });
});

describe('T6 节点内容 prompt', () => {
  it('render 带字数区间、标记语法、来源与争议要求', () => {
    const user = specOf('T6').render(T6_INPUT);
    expect(user).toContain('600–1200');
    expect(user).toContain('[[term:key|显示文本]]');
    expect(user).toContain('[[kw');
    expect(user).toContain('sources');
    expect(user).toContain('disputed=true');
    expect(user).toContain('学习率不是梯度');
    expect(user).toContain('机器学习');
    expect(user).toContain('重点辨析易混概念与常见误解');
  });

  it('system 写明 600–1200 字、真实相关标记键、2–4 条来源与高风险领域', () => {
    const system = specOf('T6').system;
    expect(system).toContain('600–1200 字');
    expect(system).toContain('2–5 个');
    expect(system).toContain('2–4 条');
    expect(system).toContain('真实相关');
    expect(system).toContain('医疗/法律/金融/用药');
    expect(system).toContain('cplusplus');
  });
});

describe('T7 / T8 术语 prompt', () => {
  it('T7 简介 ≤60 字且不复述整段', () => {
    const spec = specOf('T7');
    expect(spec.system).toContain('60');
    expect(spec.system).toContain('一句话');
    const user = spec.render(T7_INPUT);
    expect(user).toContain('链式法则');
    expect(user).toContain('梯度下降求导时用到链式法则');
  });

  it('T8 详细 300–600 字并带 sources 与 confidence', () => {
    const spec = specOf('T8');
    expect(spec.system).toContain('300–600 字');
    expect(spec.system).toContain('sources');
    const user = spec.render(T8_INPUT);
    expect(user).toContain('300–600');
    expect(user).toContain('textbook|docs|paper|web');
  });
});

describe('T9 别名判定 prompt', () => {
  it('render 列出全部 newLabels 与现有 canonicalKey，并强调保守规则', () => {
    const user = specOf('T9').render(T9_INPUT);
    expect(user).toContain('梯度下降法');
    expect(user).toContain('SVM');
    expect(user).toContain('canonicalKey=梯度下降');
    expect(user).toContain('canonicalKey=支持向量机');
    expect(user).toContain('拿不准');
    expect(user).toContain('null + false');
  });

  it('system 明确只有确定同义才 certain=true', () => {
    const system = specOf('T9').system;
    expect(system).toContain('保守');
    expect(system).toContain('certain=true');
    expect(system).toContain('certain=false');
    expect(system).toContain('上下位');
    expect(system).toContain('cplusplus');
  });
});

describe('T10 内容自检 prompt', () => {
  it('render 带原文引用块与 span 逐字复制要求', () => {
    const user = specOf('T10').render(T10_INPUT);
    expect(user).toContain('# 梯度下降');
    expect(user).toContain('一定收敛到全局最优');
    expect(user).toContain('span');
    expect(user).toContain('<<<');
    expect(user).toContain('pass');
    expect(user).toContain('disputed（是否已标争议）：true');
  });

  it('system 要求 span 是原文精确子串、pass 与 issues 一致', () => {
    const system = specOf('T10').system;
    expect(system).toContain('精确原文子串');
    expect(system).toContain('factual-risk');
    expect(system).toContain('overclaim');
    expect(system).toContain('missing-source');
    expect(system).toContain('issues.length === 0');
  });
});
