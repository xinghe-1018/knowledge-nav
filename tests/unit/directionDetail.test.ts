import { describe, expect, it } from 'vitest';
import { TASK_SPECS, zT11Input, zT11Output } from '@/services/llm/contracts';
import { mockT11 } from '@/services/llm/mock/fixtures';

const base = {
  label: '机器学习',
  overview: '机器学习研究从数据里归纳规律而不是手写规则：给模型样本与目标，让它自己调参数去拟合；核心张力是拟合与泛化。',
  coverage: ['监督学习与标签', '损失函数与优化', '过拟合与正则化'],
  prerequisites: ['人工智能'],
  outcomes: ['能独立跑通一个训练-评估闭环'],
};

describe('T11 方向详情契约', () => {
  it('输入 schema 接受 label/path/depth', () => {
    expect(zT11Input.safeParse({ label: '机器学习', path: '计算机/人工智能', depth: 2 }).success).toBe(true);
    expect(zT11Input.safeParse({ label: '' }).success).toBe(false);
  });
  it('合法输出通过', () => {
    expect(zT11Output.safeParse(base).success).toBe(true);
  });
  it('coverage 少于 3 条 / 重复 拒绝', () => {
    expect(zT11Output.safeParse({ ...base, coverage: ['a', 'b'] }).success).toBe(false);
    expect(zT11Output.safeParse({ ...base, coverage: ['a', 'a', 'b'] }).success).toBe(false);
  });
  it('overview 字数护栏 40–400', () => {
    expect(zT11Output.safeParse({ ...base, overview: '太短' }).success).toBe(false);
    expect(zT11Output.safeParse({ ...base, overview: '字'.repeat(401) }).success).toBe(false);
  });
  it('prerequisites 不得包含方向自身', () => {
    expect(zT11Output.safeParse({ ...base, prerequisites: ['机器学习'] }).success).toBe(false);
  });
  it('validateOutput：label 不同键 / 空白列表项 报错', () => {
    const validate = TASK_SPECS.T11.validateOutput;
    expect(validate).toBeDefined();
    if (validate === undefined) return;
    expect(validate({ label: '机器学习' }, { ...base, label: '深度学习' })).toContain('label');
    expect(validate({ label: '机器学习' }, { ...base, coverage: ['  ', 'b', 'c'] })).toContain('空白');
    expect(validate({ label: '机器学习' }, base)).toBeNull();
  });
  it('T11 可缓存（详情同方向不重烧）', () => {
    expect(TASK_SPECS.T11.cacheable).toBe(true);
  });
});

describe('mockT11 确定性', () => {
  it('已知方向给真实概述且过 schema', () => {
    const out = mockT11({ label: '机器学习', path: '计算机/人工智能', depth: 2 });
    expect(zT11Output.safeParse(out).success).toBe(true);
    expect(out.overview).toContain('泛化');
  });
  it('未知方向给通用模板（不拼造子方向）且过 schema', () => {
    const out = mockT11({ label: '某个自定义方向' });
    expect(zT11Output.safeParse(out).success).toBe(true);
    expect(out.prerequisites).toEqual([]);
  });
  it('同输入同输出', () => {
    const a = mockT11({ label: '数据库', depth: 1 });
    const b = mockT11({ label: '数据库', depth: 1 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
