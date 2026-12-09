import { describe, expect, it } from 'vitest';
import {
  HIGH_RISK_DOMAINS,
  assessContentRisk,
  guardNodeContent,
  runContentSelfCheck,
  shouldSelfCheck,
} from '@/services/contentGuard';
import type { T10Output } from '@/services/llm/contracts';
import type { LlmGateway } from '@/services/llm/gateway';
import type { NodeContent } from '@/types';

function makeContent(patch: Partial<NodeContent> = {}): NodeContent {
  return {
    markdown: '梯度下降沿负梯度方向更新参数。',
    sources: [{ title: '机器学习（周志华）', type: 'textbook', verified: false }],
    confidence: 'high',
    cachedAt: 0,
    ...patch,
  };
}

interface RunCall {
  task: string;
  input: unknown;
}

/** 最小 T10 假网关：记录调用并返回固定输出（不关心 TaskResult 其余字段）。 */
function makeT10Gateway(output: T10Output, calls: RunCall[]): LlmGateway {
  const run = async (task: string, input: unknown) => {
    calls.push({ task, input });
    return { output };
  };
  return { run } as unknown as LlmGateway;
}

describe('assessContentRisk', () => {
  it('医疗/用药文本判为高风险并给出命中词', () => {
    const risk = assessContentRisk({
      label: '二甲双胍',
      markdown: '二甲双胍是常见的降糖药物，常规起始剂量为每日 500mg，需遵医嘱。',
    });
    expect(risk.highRisk).toBe(true);
    expect(risk.matched).toContain('药物');
    expect(risk.matched).toContain('剂量');
  });

  it('金融投资文本判为高风险', () => {
    const risk = assessContentRisk({ label: '指数基金定投', markdown: '长期投资指数基金的年化收益率通常会回归均值。' });
    expect(risk.highRisk).toBe(true);
    expect(risk.matched).toContain('投资');
  });

  it('纯技术文本不误判，且命中词为空', () => {
    const risk = assessContentRisk({ label: '梯度下降', markdown: '梯度下降沿负梯度方向更新参数，学习率控制步长。' });
    expect(risk).toEqual({ highRisk: false, matched: [] });
  });

  it('MINOR-11：领域专属英文词同样判高风险（dosage/lawsuit/investment）', () => {
    expect(assessContentRisk({ label: 'Metformin', markdown: 'The usual starting dosage is 500mg daily.' }).highRisk).toBe(true);
    expect(assessContentRisk({ label: 'Tort', markdown: 'The plaintiff filed a lawsuit against the defendant.' }).highRisk).toBe(true);
    expect(assessContentRisk({ label: 'Asset', markdown: 'A diversified portfolio may include a hedge fund.' }).highRisk).toBe(true);
    // 普通技术英文不误判
    expect(assessContentRisk({ label: 'Gradient descent', markdown: 'The learning rate controls the step size of each update.' }).highRisk).toBe(false);
  });

  it('关键词表覆盖医疗/用药/法律/金融四个领域', () => {
    expect(HIGH_RISK_DOMAINS.map((domain) => domain.domain)).toEqual(['医疗与疾病', '用药', '法律', '金融与投资']);
    for (const domain of HIGH_RISK_DOMAINS) expect(domain.keywords.length).toBeGreaterThan(0);
  });
});

describe('guardNodeContent', () => {
  it('高风险内容强制 disputed=true，其余字段原样保留', () => {
    const content = makeContent({
      markdown: '布洛芬的成人常用剂量为每次 200mg，用药前请咨询医生。',
    });
    const guarded = guardNodeContent(content, { label: '布洛芬', markdown: content.markdown });
    expect(guarded.disputed).toBe(true);
    expect(guarded.markdown).toBe(content.markdown);
    expect(guarded.sources).toBe(content.sources);
    expect(guarded.confidence).toBe('high');
    // 不改入参：护栏只返回新对象。
    expect(content.disputed).toBeUndefined();
  });

  it('非高风险内容原样返回（引用不变）', () => {
    const content = makeContent();
    const guarded = guardNodeContent(content, { label: '梯度下降', markdown: content.markdown });
    expect(guarded).toBe(content);
  });
});

describe('shouldSelfCheck', () => {
  it('low 置信或已标争议才送 T10 自检', () => {
    expect(shouldSelfCheck(makeContent({ confidence: 'low' }))).toBe(true);
    expect(shouldSelfCheck(makeContent({ disputed: true }))).toBe(true);
    expect(shouldSelfCheck(makeContent({ confidence: 'medium' }))).toBe(false);
    expect(shouldSelfCheck(makeContent())).toBe(false);
  });
});

describe('runContentSelfCheck', () => {
  it('调用 T10 并原样返回 issues；pass 以 issues 是否为空重算', async () => {
    const calls: RunCall[] = [];
    const gateway = makeT10Gateway(
      {
        issues: [
          {
            type: 'overclaim',
            span: '一定收敛',
            suggestion: '补充收敛条件',
          },
        ],
        // 故意给 true，验证 pass 不被模型的自相矛盾说法带偏。
        pass: true,
      },
      calls,
    );
    const content = makeContent({ markdown: '一定收敛到全局最优。', disputed: true });
    const result = await runContentSelfCheck(gateway, content);
    expect(result.issues).toHaveLength(1);
    expect(result.pass).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.task).toBe('T10');
    const input = calls[0]?.input as { markdown: string; confidence: string; sources: unknown[]; disputed?: boolean };
    expect(input.markdown).toBe(content.markdown);
    expect(input.confidence).toBe('high');
    expect(input.disputed).toBe(true);
    // 来源只传契约允许的 title/type/url，不带前端字段 verified。
    expect(Object.keys(input.sources[0] as object)).toEqual(['title', 'type']);
  });

  it('没有问题时 pass=true', async () => {
    const calls: RunCall[] = [];
    const gateway = makeT10Gateway({ issues: [], pass: true }, calls);
    const result = await runContentSelfCheck(gateway, makeContent({ confidence: 'low' }));
    expect(result).toEqual({ issues: [], pass: true });
  });
});
