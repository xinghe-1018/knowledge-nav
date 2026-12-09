import { describe, expect, it } from 'vitest';
import { autoMarkTerms } from '@/services/autoTerms';

/** 反引号用 \x60 拼，避免测试源码里的代码围栏干扰阅读。 */
const FENCE = '\x60\x60\x60';
const TICK = '\x60';

describe('自动术语标记（OUTLINE §12.ay）', () => {
  it('中文全称（英文缩写）只标中文全称，括号缩写原样保留', () => {
    expect(autoMarkTerms('核心框架是马尔可夫决策过程（MDP）——状态、动作与奖励。')).toBe(
      '核心框架是[[term-auto:马尔可夫决策过程|马尔可夫决策过程]]（MDP）——状态、动作与奖励。',
    );
  });

  it('英文缩写（中文全称）同样只标中文全称', () => {
    expect(autoMarkTerms('强化学习里的 POMDP（部分可观测马尔可夫决策过程）是扩展。')).toBe(
      '强化学习里的 POMDP（[[term-auto:部分可观测马尔可夫决策过程|部分可观测马尔可夫决策过程]]）是扩展。',
    );
  });

  it('中文叙述里的「叫做 / 所谓」会被裁掉，只标术语本体', () => {
    expect(autoMarkTerms('一种叫做马尔可夫决策过程（MDP）的方法。')).toBe(
      '一种叫做[[term-auto:马尔可夫决策过程|马尔可夫决策过程]]（MDP）的方法。',
    );
    expect(autoMarkTerms('所谓支持向量机（SVM）就是最大间隔分类器。')).toBe(
      '所谓[[term-auto:支持向量机|支持向量机]]（SVM）就是最大间隔分类器。',
    );
  });

  it('半角括号与空格写法也认', () => {
    expect(autoMarkTerms('用支持向量机 (SVM) 做分类。')).toBe(
      '用[[term-auto:支持向量机|支持向量机]] (SVM) 做分类。',
    );
  });

  it('独立英文缩写会被标记（MDP / LLM）', () => {
    expect(autoMarkTerms('MDP 与 LLM 都是缩写。')).toBe(
      '[[term-auto:MDP|MDP]] 与 [[term-auto:LLM|LLM]] 都是缩写。',
    );
  });

  it('代码围栏与行内代码不动', () => {
    const md = FENCE + 'ts\nconst MDP = 1;\n' + FENCE + '\n用 ' + TICK + 'MDP' + TICK + ' 表示状态。';
    expect(autoMarkTerms(md)).toBe(md);
  });

  it('已有 [[term]] / [[kw]] 标记不重复包一层', () => {
    const md = '看 [[term:mdp|马尔可夫决策过程]]（MDP）和 [[kw:强化学习|强化学习]]。';
    expect(autoMarkTerms(md)).toBe(
      '看 [[term:mdp|马尔可夫决策过程]]（MDP）和 [[kw:强化学习|强化学习]]。',
    );
  });

  it('markdown 链接与裸 URL 不动', () => {
    const md = '见 [OpenAI 文档](https://api.openai.com/v1/API) 与 https://example.com/LLM 说明。';
    expect(autoMarkTerms(md)).toBe(md);
  });

  it('小写英文不标，避免把普通单词当术语', () => {
    expect(autoMarkTerms('policy 和 value 是两个函数。')).toBe('policy 和 value 是两个函数。');
  });

  it('幂等：对已处理结果再跑一次不变', () => {
    const once = autoMarkTerms('马尔可夫决策过程（MDP）是基础。');
    expect(autoMarkTerms(once)).toBe(once);
  });
});
