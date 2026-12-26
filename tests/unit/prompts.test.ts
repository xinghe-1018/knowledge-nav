import { describe, expect, it } from 'vitest';
import { SYSTEM_PROMPT_BASE, buildMessages, buildRepairMessage } from '@/services/llm/prompts';
import { LLM_TASK_IDS } from '@/services/llm/tasks';
import type { LlmTaskId } from '@/services/llm/tasks';

/** system + user 拼成一段文本，方便对 prompt 文本做断言。 */
function joined(task: LlmTaskId, input: unknown): string {
  return buildMessages(task, input)
    .map((message) => message.content)
    .join('\n');
}

const T1_INPUT = { direction: '机器学习', depth: 3 };

const SAMPLE_INPUTS: Record<LlmTaskId, unknown> = {
  T1: T1_INPUT,
  T2: { direction: '机器学习', selfReport: '我学过线性代数，但特征工程容易搞混。' },
  T3: {
    direction: '机器学习',
    targetConcept: '监督学习',
    difficulty: 2,
    history: [{ id: 'q1', difficulty: 1, verdict: 'correct', answer: 'A' }],
    testedConcepts: ['决策树'],
  },
  T4: {
    question: '什么是过拟合？',
    referenceAnswer: '模型在训练集表现好、在测试集表现差。',
    userAnswer: '记住了训练数据，测试集没管。',
  },
  T5: {
    node: { label: '梯度下降', canonicalKey: '梯度下降', granularity: 2 },
    masterySummary: '对学习率一知半解',
    excludeLabels: ['反向传播'],
    count: 5,
  },
  T6: { label: '梯度下降', canonicalKey: '梯度下降', granularity: 2, parentPath: ['机器学习'] },
  T7: { termKey: '链式法则', label: '链式法则', context: '梯度下降求导时用到链式法则。' },
  T8: { termKey: '链式法则', label: '链式法则', context: '梯度下降求导时用到链式法则。' },
  T9: { newLabels: ['梯度下降法'], existingNodes: [{ label: '梯度下降', canonicalKey: '梯度下降' }] },
  T10: { markdown: '# 梯度下降', confidence: 'medium' },
  T11: { label: '机器学习', path: '计算机/人工智能', depth: 2 },
  T12: {
    question: '梯度下降为什么需要学习率？',
    history: [{ role: 'user', text: '我想先搞懂学习率' }],
    context: { route: '/node/x', nodeLabel: '梯度下降' },
  },
};

const EXPECTED_USER_STRINGS: Record<LlmTaskId, string[]> = {
  T1: ['机器学习', 'depth'],
  T2: ['机器学习', '特征工程容易搞混'],
  T3: ['监督学习', 'testedConcepts', 'q1'],
  T4: ['过拟合', '记住了训练数据'],
  T5: ['梯度下降', 'excludeLabels'],
  T6: ['梯度下降'],
  T7: ['链式法则'],
  T8: ['链式法则'],
  T9: ['梯度下降法'],
  T10: ['梯度下降'],
  T11: ['机器学习', '计算机/人工智能', 'coverage'],
  T12: ['梯度下降', '学习率', 'route'],
};

describe('buildMessages：T1 方向分解', () => {
  it('depth=3 的 prompt 含 depth / leaf / 禁止后缀拼造等护栏关键词', () => {
    const text = joined('T1', T1_INPUT);

    expect(text).toContain('depth');
    expect(text).toContain('leaf');
    expect(text).toContain('6–10');
    expect(text).toContain('基础');
    expect(text).toContain('核心理论');
    expect(text).toContain('方法与技术');
    expect(text).toContain('应用领域');
    expect(text).toContain('视角');
    expect(text).toContain('canonicalKey');
    expect(text).toContain('父 label + 通用后缀');
  });

  it('depth 0 与 depth 3 渲染文本不同（深度提示真的进 prompt）', () => {
    const messages0 = buildMessages('T1', { direction: '机器学习', depth: 0 });
    const messages3 = buildMessages('T1', T1_INPUT);
    const text0 = messages0[1].content;
    const text3 = messages3[1].content;

    expect(text0).not.toBe(text3);
    expect(text0).toContain('depth = 0');
    expect(text3).toContain('depth = 3');
    expect(text3).toContain('已达深度上限 3');
    expect(text3).toContain('必须输出 leaf=true');
    expect(text0).not.toContain('已达深度上限');
    expect(text0).toContain('6–10 个真实学科子方向');
  });

  it('leaf 必须为空 + 子方向不得等于父与兄弟', () => {
    const text = joined('T1', { direction: '机器学习', depth: 1 });

    expect(text).toContain('leaf=true 时必须返回空数组');
    expect(text).toContain('不得等于父方向');
    expect(text).toContain('兄弟之间也不得重复');
    expect(text).toContain('真实学科分支');
  });
});

describe('buildMessages：T2 自述诊断', () => {
  it('quote 必须是自述原文子串，且禁止改写/拼接/跨句拼接', () => {
    const text = joined('T2', SAMPLE_INPUTS.T2);

    expect(text).toContain('原文子串');
    expect(text).toContain('逐字');
    expect(text).toContain('不得改写');
    expect(text).toContain('不得拼接');
    expect(text).toContain('不得跨句拼接');
    // claim 四档含义必须写清
    expect(text).toContain('knows');
    expect(text).toContain('fuzzy');
    expect(text).toContain('confused');
    expect(text).toContain('missing');
    // label 必须是可独立提问的术语，不能把用户的整句自述当概念。
    expect(text).toContain('知识点名称');
    expect(text).toContain('不是一句自述');
    expect(text).toContain('我看过一些机器学习的科普视频');
    expect(text).toContain('不要求是原文子串');
  });

  it('user 消息原样带上自述原文', () => {
    const messages = buildMessages('T2', SAMPLE_INPUTS.T2);
    expect(messages[1].content).toContain('我学过线性代数，但特征工程容易搞混。');
  });
});

describe('buildMessages：T3 测量出题', () => {
  it('含题型配比、testedConcepts 排除、真实前置与单题输出约束', () => {
    const text = joined('T3', SAMPLE_INPUTS.T3);

    expect(text).toContain('mcq 60%');
    expect(text).toContain('true-false 20%');
    expect(text).toContain('short 20%');
    expect(text).toContain('testedConcepts');
    expect(text).toContain('不得再作为目标');
    expect(text).toContain('真实前置');
    expect(text).toContain('省略');
    expect(text).toContain('一次只出一题');
    expect(text).toContain('4 个互斥选项');
    expect(text).toContain('answer 必须是选项之一');
    expect(text).toContain('不要包一层');
  });

  it('user 消息渲染目标概念、难度语义与已答历史的具体值', () => {
    const text = joined('T3', SAMPLE_INPUTS.T3);

    expect(text).toContain('监督学习');
    expect(text).toContain('2 = 理解/解释');
    expect(text).toContain('q1');
    expect(text).toContain('verdict=correct');
    expect(text).toContain('决策树');
  });
});

describe('buildMessages：T4 简答判分', () => {
  it('含 80 字上限与 partial 说明，且不因措辞差异判错', () => {
    const text = joined('T4', SAMPLE_INPUTS.T4);

    expect(text).toContain('80 字');
    expect(text).toContain('partial');
    expect(text).toContain('指出缺的是哪一点');
    expect(text).toContain('不因措辞');
    expect(text).toContain('correct');
    expect(text).toContain('wrong');
  });

  it('user 消息带上题干、参考答案与用户答案', () => {
    const messages = buildMessages('T4', SAMPLE_INPUTS.T4);
    const user = messages[1].content;

    expect(user).toContain('什么是过拟合？');
    expect(user).toContain('测试集表现差');
    expect(user).toContain('记住了训练数据，测试集没管。');
  });
});

describe('buildMessages：全部任务', () => {
  it('LLM_TASK_IDS 每个任务都能构建 2 条消息且 user 含输入关键值', () => {
    for (const task of LLM_TASK_IDS) {
      const messages = buildMessages(task, SAMPLE_INPUTS[task]);

      expect(messages).toHaveLength(2);
      expect(messages[0].role).toBe('system');
      expect(messages[1].role).toBe('user');
      expect(messages[0].content).toContain(SYSTEM_PROMPT_BASE);
      expect(messages[0].content).toContain('当前任务：' + task);

      for (const expected of EXPECTED_USER_STRINGS[task]) {
        expect(messages[1].content).toContain(expected);
      }
    }
  });

  it('T5–T10 命中专属 prompt（不再是通用兜底）', () => {
    for (const task of ['T5', 'T6', 'T7', 'T8', 'T9', 'T10'] as const) {
      const messages = buildMessages(task, SAMPLE_INPUTS[task]);

      expect(messages).toHaveLength(2);
      // 专属 prompt：user 段是渲染后的指令，不再是一坨输入 JSON（兜底模板以「输入 JSON：」开头）
      expect(messages[1].content).not.toContain('输入 JSON：');
      expect(messages[1].content).toContain('输出要求：');
      // system 段带任务编号，且仍拼着通用规则与任务标签
      expect(messages[0].content).toContain('（' + task + '）');
      expect(messages[0].content).toContain('只输出 JSON');
      expect(messages[0].content).toContain('当前任务：' + task);
    }
  });
});

describe('buildRepairMessage', () => {
  it('把校验问题原文带进修复提示', () => {
    const message = buildRepairMessage('subDirections 数量不足 6');
    expect(message).toContain('subDirections 数量不足 6');
    expect(message).toContain('JSON');
  });
});

describe('render 容错', () => {
  it('输入缺字段时 buildMessages 不抛错', () => {
    for (const task of LLM_TASK_IDS) {
      expect(() => buildMessages(task, {})).not.toThrow();
      expect(() => buildMessages(task, null)).not.toThrow();
    }
  });
});
