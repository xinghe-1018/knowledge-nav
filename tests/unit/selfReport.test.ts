import { describe, expect, it } from 'vitest';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { isLikelyConceptLabel } from '@/lib/conceptLabel';
import type { ExtractedClaim } from '@/types';
import {
  addManualClaim,
  canConfirmSelfReport,
  confirmSelfReport,
  extractSelfReport,
  isQuoteFromRawText,
  measurableClaims,
  normalizeSelfReportClaims,
  removeClaim,
  setClaimValue,
  type SelfReportDraft,
  type SelfReportLlm,
} from '@/services/selfReport';

const RAW = '我学过一些机器学习，梯度下降能自己推，正则化只是听说过，深度学习没接触过。矩阵这块我很熟。';

function claimOf(label: string, value: ExtractedClaim['claim'], quote: string): ExtractedClaim {
  return { canonicalKey: canonicalKeyOf(label), label, claim: value, quote };
}

class FakeLlm implements SelfReportLlm {
  readonly calls: Array<{ input: unknown; bypassCache?: boolean }> = [];
  private readonly batches: ExtractedClaim[][];

  constructor(batches: ExtractedClaim[][]) {
    this.batches = batches;
  }

  async run(_task: 'T2', input: unknown, options?: { bypassCache?: boolean }): Promise<{ output: unknown }> {
    this.calls.push({ input, ...(options?.bypassCache === undefined ? {} : { bypassCache: options.bypassCache }) });
    const batch = this.batches[Math.min(this.calls.length - 1, this.batches.length - 1)];
    return { output: { extracted: batch } };
  }
}

describe('quote 必须是自述原文子串（§7.2 T2）', () => {
  it('原样子串通过；忽略空白差异也通过', () => {
    expect(isQuoteFromRawText('梯度下降能自己推', RAW)).toBe(true);
    expect(isQuoteFromRawText('梯度下降 能自己推', RAW)).toBe(true);
    expect(isQuoteFromRawText('', RAW)).toBe(false);
  });

  it('改写/拼接/跨句拼接的引文一律不通过', () => {
    expect(isQuoteFromRawText('我会梯度下降', RAW)).toBe(false);
    expect(isQuoteFromRawText('我学过一些机器学习矩阵这片我很熟', RAW)).toBe(false);
  });
});

describe('label 必须是知识点名称（自述句不得进入测量）', () => {
  it('整句自述、学习经历和程度评价不算知识点名称', () => {
    for (const label of [
      '我看过一些机器学习的科普视频',
      '知道梯度下降大概是沿负梯度方向更新参数',
      '但数学比较模糊',
      '没系统学过线性代数和偏导数',
      '做过两个小项目',
      '调过学习率',
      '对损失函数和过拟合的理解很混淆',
      '线性代数能自己推导',
      '我对线性代数的理解很模糊',
    ]) {
      expect(isLikelyConceptLabel(label), label).toBe(false);
    }
  });

  it('合法术语不被误拦（含「比较」「自我」「过」等字样的真实概念）', () => {
    for (const label of ['梯度下降', 'Transformer', '比较文学', '自我效能', '过拟合', '随机梯度下降', 'C++', 'SQL 与查询优化', '卷积神经网络', 'Adam 优化器']) {
      expect(isLikelyConceptLabel(label), label).toBe(true);
    }
  });

  it('规范化时丢弃整句 label，保留同一条自述里的合法概念并给出原因', () => {
    const raw = '我看过一些机器学习的科普视频，也学过梯度下降。';
    const parsed = normalizeSelfReportClaims(raw, [
      claimOf('梯度下降', 'knows', '也学过梯度下降'),
      claimOf('我看过一些机器学习的科普视频', 'knows', '我看过一些机器学习的科普视频'),
    ]);
    expect(parsed.claims.map((item) => item.label)).toEqual(['梯度下降']);
    expect(parsed.dropped).toHaveLength(1);
    expect(parsed.dropped[0]?.reason).toContain('知识点名称');
    expect(parsed.warnings.join('')).toContain('已丢弃');
  });
});

describe('断言本地校验（normalizeSelfReportClaims）', () => {
  it('保留有效断言，丢弃 quote 对不上原文的，并给出可读原因', () => {
    const parsed = normalizeSelfReportClaims(RAW, [
      claimOf('梯度下降', 'knows', '梯度下降能自己推'),
      claimOf('强化学习', 'fuzzy', '我强化学习挺好的'), // 原文没有
    ]);
    expect(parsed.claims).toHaveLength(1);
    expect(parsed.claims[0]?.label).toBe('梯度下降');
    expect(parsed.dropped).toHaveLength(1);
    expect(parsed.dropped[0]?.label).toBe('强化学习');
    expect(parsed.dropped[0]?.reason).toContain('原文');
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it('强制 canonicalKey = canonicalKeyOf(label)（§6.6 不变式）', () => {
    const parsed = normalizeSelfReportClaims(RAW, [
      { canonicalKey: 'MODEL-WRONG-KEY', label: '梯度下降', claim: 'knows', quote: '梯度下降能自己推' },
    ]);
    expect(parsed.claims[0]?.canonicalKey).toBe(canonicalKeyOf('梯度下降'));
  });

  it('同一概念多条断言只留最强一条（knows > fuzzy > confused > missing）', () => {
    const parsed = normalizeSelfReportClaims('我会梯度下降，梯度下降我熟。', [
      { canonicalKey: 'k', label: '梯度下降', claim: 'fuzzy', quote: '我会梯度下降' },
      { canonicalKey: 'k', label: '梯度下降', claim: 'knows', quote: '梯度下降我熟' },
      { canonicalKey: 'k', label: '梯度下降', claim: 'confused', quote: '我会梯度下降' },
    ]);
    expect(parsed.claims).toHaveLength(1);
    expect(parsed.claims[0]?.claim).toBe('knows');
  });

  it('超过 20 条截断并警告', () => {
    const raw = Array.from({ length: 25 }, (_, index) => '概念' + index).join('，');
    const claims = Array.from({ length: 25 }, (_, index) =>
      claimOf('概念' + index, 'fuzzy', '概念' + index),
    );
    const parsed = normalizeSelfReportClaims(raw, claims);
    expect(parsed.claims).toHaveLength(20);
    expect(parsed.warnings.some((text) => text.includes('截断'))).toBe(true);
  });
});

describe('extractSelfReport（T2 调用 + 降级）', () => {
  it('正常路径：一次调用、返回 draft（未确认）含方向与原文', async () => {
    const llm = new FakeLlm([[claimOf('梯度下降', 'knows', '梯度下降能自己推')]]);
    const draft = await extractSelfReport(llm, { direction: '机器学习', rawText: RAW });
    expect(llm.calls).toHaveLength(1);
    expect(draft.direction).toBe('机器学习');
    expect(draft.rawText).toBe(RAW);
    expect(draft.confirmed).toBe(false);
    expect(draft.claims).toHaveLength(1);
    expect((llm.calls[0]?.input as { selfReport: string }).selfReport).toBe(RAW);
  });

  it('全部 quote 无效时 bypassCache 重试一次；仍无效则空断言 + 提示手动补充', async () => {
    const llm = new FakeLlm([[claimOf('强化学习', 'fuzzy', '我强化学习挺好')]]);
    const draft = await extractSelfReport(llm, { direction: '机器学习', rawText: RAW });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[0]?.bypassCache).toBe(false);
    expect(llm.calls[1]?.bypassCache).toBe(true);
    expect(draft.claims).toHaveLength(0);
    expect(draft.warnings.some((text) => text.includes('手动补充'))).toBe(true);
  });

  it('重试成功则采用第二次结果', async () => {
    const llm = new FakeLlm([
      [claimOf('强化学习', 'fuzzy', '我强化学习挺好')],
      [claimOf('梯度下降', 'knows', '梯度下降能自己推')],
    ]);
    const draft = await extractSelfReport(llm, { direction: '机器学习', rawText: RAW });
    expect(llm.calls).toHaveLength(2);
    expect(draft.claims).toHaveLength(1);
    expect(draft.claims[0]?.label).toBe('梯度下降');
  });

  it('模型返回空列表：不重试，给「可直接小测」提示', async () => {
    const llm = new FakeLlm([[]]);
    const draft = await extractSelfReport(llm, { direction: '机器学习', rawText: RAW });
    expect(llm.calls).toHaveLength(1);
    expect(draft.claims).toHaveLength(0);
    expect(draft.warnings.some((text) => text.includes('小测'))).toBe(true);
  });
});

describe('确认屏编辑', () => {
  const baseDraft = (): SelfReportDraft => ({
    direction: '机器学习',
    rawText: RAW,
    claims: [
      claimOf('梯度下降', 'knows', '梯度下降能自己推'),
      claimOf('正则化', 'fuzzy', '正则化只是听说过'),
    ],
    dropped: [],
    warnings: [],
    confirmed: false,
  });

  it('改 claim 值只影响目标概念', () => {
    const next = setClaimValue(baseDraft(), canonicalKeyOf('正则化'), 'confused');
    expect(next.claims.find((item) => item.label === '正则化')?.claim).toBe('confused');
    expect(next.claims.find((item) => item.label === '梯度下降')?.claim).toBe('knows');
  });

  it('删除断言', () => {
    const next = removeClaim(baseDraft(), canonicalKeyOf('正则化'));
    expect(next.claims).toHaveLength(1);
    expect(next.claims[0]?.label).toBe('梯度下降');
  });

  it('手动补充断言：quote 用 label 本身、同键覆盖、空 label 忽略', () => {
    const added = addManualClaim(baseDraft(), { label: '矩阵', claim: 'knows' });
    expect(added.claims.find((item) => item.label === '矩阵')?.quote).toBe('矩阵');
    const overwritten = addManualClaim(added, { label: '梯度下降', claim: 'fuzzy' });
    expect(overwritten.claims.filter((item) => item.label === '梯度下降')).toHaveLength(1);
    expect(overwritten.claims.find((item) => item.label === '梯度下降')?.claim).toBe('fuzzy');
    expect(addManualClaim(added, { label: '   ', claim: 'knows' }).claims).toHaveLength(added.claims.length);
  });

  it('确认生成 SelfReport：confirmedByUser=true；缺方向/原文时拒绝', () => {
    const report = confirmSelfReport(baseDraft());
    expect(report.confirmedByUser).toBe(true);
    expect(report.rawText).toBe(RAW);
    expect(report.extracted).toHaveLength(2);
    expect(canConfirmSelfReport({ ...baseDraft(), rawText: '  ' })).toBe(false);
    expect(canConfirmSelfReport({ ...baseDraft(), direction: '' })).toBe(false);
    expect(() => confirmSelfReport({ ...baseDraft(), direction: '' })).toThrow('自述不完整');
  });

  it('T2 失败降级：不抛错，返回空断言 + 可读警告，仍可手动补充', async () => {
    const failing = {
      async run(): Promise<{ output: unknown }> {
        throw Object.assign(new Error('网络不可用'), { code: 'network' });
      },
    } satisfies SelfReportLlm;
    const draft = await extractSelfReport(failing, { direction: '机器学习', rawText: RAW });
    expect(draft.claims).toHaveLength(0);
    expect(draft.warnings.join('')).toContain('手动补充');
    // 降级后确认屏仍可用（手动补一条就能继续）
    const withManual = addManualClaim(draft, { label: '梯度下降', claim: 'knows' });
    expect(canConfirmSelfReport(withManual)).toBe(true);
  });

  it('T2 超时/中止向上抛（用户取消不吞成降级）', async () => {
    const aborted = {
      async run(): Promise<{ output: unknown }> {
        throw Object.assign(new Error('已取消'), { code: 'aborted' });
      },
    } satisfies SelfReportLlm;
    await expect(extractSelfReport(aborted, { direction: '机器学习', rawText: RAW })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('测量只要 knows/fuzzy；confused/missing 不考但仍保留', () => {
    const all = [
      claimOf('梯度下降', 'knows', '梯度下降能自己推'),
      claimOf('正则化', 'fuzzy', '正则化只是听说过'),
      claimOf('深度学习', 'missing', '深度学习没接触过'),
      claimOf('矩阵', 'confused', '矩阵这块我很熟'),
    ];
    const measurable = measurableClaims(all);
    expect(measurable.map((item) => item.label)).toEqual(['梯度下降', '正则化']);
  });
});
