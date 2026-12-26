import { describe, expect, it } from 'vitest';
import { TASK_SPECS } from '@/services/llm/contracts';
import { createLlmGateway } from '@/services/llm/gateway';
import { buildMockOutput } from '@/services/llm/mock/fixtures';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { isLikelyConceptLabel } from '@/lib/conceptLabel';
import { DEMO_SELF_REPORT } from '@/lib/demo';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';

function mockGateway() {
  return createLlmGateway({ getSettings: () => ({ ...DEFAULT_SETTINGS, mockMode: true }) });
}

describe('mock 模式 T1–T10（OUTLINE §7.1）', () => {
  it('T1 方向分解：6–10 个子方向', async () => {
    const result = await mockGateway().run('T1', { direction: '机器学习' });
    expect(result.mock).toBe(true);
    expect(result.output.subDirections.length).toBeGreaterThanOrEqual(6);
    expect(result.output.subDirections.length).toBeLessThanOrEqual(10);
    expect(TASK_SPECS.T1.outputSchema.safeParse(result.output).success).toBe(true);
  });

  it('T1 maxDepth 护栏：depth<maxDepth 仍可细分，depth≥maxDepth 才 leaf（§6.7）', async () => {
    const deeper = await mockGateway().run('T1', { direction: '机器学习', depth: 3, maxDepth: 4 });
    expect(deeper.output.leaf).toBe(false);
    expect(deeper.output.subDirections.length).toBeGreaterThanOrEqual(6);
    const atCap = await mockGateway().run('T1', { direction: '机器学习', depth: 4, maxDepth: 4 });
    expect(atCap.output.leaf).toBe(true);
    expect(atCap.output.subDirections).toHaveLength(0);
    // 缺省 maxDepth = 3（设置默认值）
    const defaultCap = await mockGateway().run('T1', { direction: '机器学习', depth: 3 });
    expect(defaultCap.output.leaf).toBe(true);
  });

  it('T2 mock 只抽知识点名称（不再把整句自述截 18 字当 label），canonicalKey 仍由最终 label 归一化', async () => {
    const result = await mockGateway().run('T2', { direction: '机器学习', selfReport: DEMO_SELF_REPORT });
    const labels = result.output.extracted.map((claim) => claim.label);
    expect(labels).toEqual(['机器学习', '梯度下降', '梯度', '数学', '线性代数', '偏导数', '学习率', '损失函数', '过拟合']);
    expect(labels.every((label) => isLikelyConceptLabel(label))).toBe(true);
    expect(result.output.extracted.some((claim) => /视频|小项目|比较模糊|很混淆/.test(claim.label))).toBe(false);
    for (const claim of result.output.extracted) {
      expect(claim.canonicalKey).toBe(canonicalKeyOf(claim.label));
      expect(DEMO_SELF_REPORT.includes(claim.quote)).toBe(true);
    }
    expect(result.output.extracted.find((claim) => claim.label === '线性代数')?.claim).toBe('missing');
    expect(result.output.extracted.find((claim) => claim.label === '过拟合')?.claim).toBe('confused');
  });

  it('T2 mock 遇到没有可识别概念的整句自述时诚实返回空，不硬造知识点', async () => {
    const result = await mockGateway().run('T2', { direction: '机器学习', selfReport: '做过两个小项目，但对这些内容的理解比较模糊。' });
    expect(result.output.extracted).toEqual([]);
  });

  it('T3 前置概念为真实概念或省略，绝不「父label+基础」拼造（§6.7）', async () => {
    const base = { direction: '机器学习', difficulty: 3 as const, history: [], testedConcepts: [] };
    const known = await mockGateway().run('T3', { ...base, targetConcept: '梯度下降' });
    expect(known.output.prerequisiteKey).toBe('链式法则');
    const unknown = await mockGateway().run('T3', { ...base, targetConcept: '某不存在概念' });
    expect(unknown.output.prerequisiteKey).toBeUndefined();
  });

  it('T6/T8 标记键指向真实概念，不递归拼接父label（§6.7 扩展）', async () => {
    const t6 = await mockGateway().run('T6', { label: '梯度下降', canonicalKey: canonicalKeyOf('梯度下降'), granularity: 2, parentPath: ['机器学习'] });
    expect(t6.output.markdown).toContain('[[term:' + canonicalKeyOf('学习率') + '|');
    expect(t6.output.markdown).not.toContain(canonicalKeyOf('梯度下降相关术语'));
    const t8 = await mockGateway().run('T8', { label: '梯度下降', termKey: canonicalKeyOf('梯度下降'), context: '节点' });
    expect(t8.output.markdown).not.toContain(canonicalKeyOf('梯度下降机制'));
    const plain = await mockGateway().run('T6', { label: '某陌生概念', canonicalKey: canonicalKeyOf('某陌生概念'), granularity: 2, parentPath: [] });
    expect(plain.output.markdown).not.toContain('[[term:');
    expect(plain.output.markdown).not.toContain('[[kw:');
  });

  it('T2 自述诊断：quote 必须是自述原文子串', async () => {
    const selfReport = '看过一些教程，但数学比较模糊，没系统学过线性代数。做过两个小项目。';
    const result = await mockGateway().run('T2', { direction: '机器学习', selfReport });
    expect(result.output.extracted.length).toBeGreaterThan(0);
    for (const item of result.output.extracted) {
      expect(selfReport.includes(item.quote)).toBe(true);
    }
    expect(result.output.extracted.some((item) => item.claim === 'fuzzy' || item.claim === 'missing')).toBe(true);
    const keys = result.output.extracted.map((item) => item.canonicalKey);
    expect(new Set(keys).size).toBe(keys.length); // 同一概念不重复抽取
  });

  it('T3 测量出题：难度与输入一致、题型合法', async () => {
    const result = await mockGateway().run('T3', {
      direction: '机器学习',
      targetConcept: '梯度下降',
      difficulty: 3,
      history: [],
      testedConcepts: [],
    });
    expect(result.output.difficulty).toBe(3);
    expect(['mcq', 'true-false', 'short']).toContain(result.output.type);
  });

  it('T4 简答判分：相似答案判对、无关答案判错、feedback ≤80 字', async () => {
    const good = await mockGateway().run('T4', {
      question: '什么是梯度下降？',
      referenceAnswer: '沿负梯度方向迭代更新参数以最小化损失函数',
      userAnswer: '沿着梯度的反方向一步步更新参数，让损失变小',
    });
    expect(good.output.verdict).toBe('correct');

    const bad = await mockGateway().run('T4', {
      question: '什么是梯度下降？',
      referenceAnswer: '沿负梯度方向迭代更新参数以最小化损失函数',
      userAnswer: '不知道',
    });
    expect(bad.output.verdict).toBe('wrong');
    expect(good.output.feedback.length).toBeLessThanOrEqual(80);
  });

  it('T5 候选批：数量正确、排除历史 label、刷新后整批换', async () => {
    const gateway = mockGateway();
    const input = {
      node: { label: '梯度下降', canonicalKey: '梯度下降', granularity: 2 },
      masterySummary: '模糊',
      excludeLabels: [] as string[],
      count: 5,
    };
    const first = await gateway.run('T5', input);
    expect(first.output.items).toHaveLength(5);
    expect(first.output.items.filter((item) => item.direction === 'vertical')).toHaveLength(2);
    expect(first.output.items.filter((item) => item.direction === 'horizontal')).toHaveLength(2);
    expect(first.output.items.filter((item) => item.direction === 'wildcard')).toHaveLength(1);
    for (const item of first.output.items) expect(item.reason.length).toBeLessThanOrEqual(20);

    const previousLabels = first.output.items.map((item) => item.label);
    const second = await gateway.run('T5', { ...input, excludeLabels: previousLabels });
    expect(second.output.items).toHaveLength(5);
    for (const item of second.output.items) {
      expect(previousLabels).not.toContain(item.label);
    }
  });

  it('T5/T6 文案不出现「父label+的+引号」拼造，概念名一律用「」包裹', async () => {
    const t5 = await mockGateway().run('T5', {
      node: { canonicalKey: '计算机', label: '计算机', granularity: 0 },
      masterySummary: '未测',
      count: 5,
      excludeLabels: [],
    });
    // 方向类概念的子方向理由应是短句，不能是「「计算机」的真实分支方向」这种把父 label 拼进理由
    for (const item of t5.output.items) {
      expect(item.reason).not.toContain('「计算机」');
      expect(item.reason.length).toBeLessThanOrEqual(20);
    }
    const reasons = new Set(t5.output.items.map((item) => item.reason));
    expect(reasons.size).toBeGreaterThan(1); // 五张卡片不能是同一句理由

    const t6 = await mockGateway().run('T6', {
      canonicalKey: '计算机',
      label: '计算机',
      granularity: 0,
      parentPath: [],
    });
    // 「与 计算机 最常一起出现」这种空格夹中文的写法不再出现
    expect(t6.output.markdown).not.toMatch(/与 计算机|把 计算机| 计算机 的/u);
    // 正文首行标题与页面 h1 同名是允许的（渲染层 stripDuplicateHeading 去重），但必须是用户能读的写法
    expect(t6.output.markdown.startsWith('## 计算机')).toBe(true);
  });

  it('T6 节点内容：600–1200 字、含 [[term]] 与 [[kw]] 标记、sources 草稿合法', async () => {
    const result = await mockGateway().run('T6', {
      label: '梯度下降',
      canonicalKey: '梯度下降',
      granularity: 2,
      parentPath: ['机器学习'],
    });
    expect(result.output.markdown.length).toBeGreaterThanOrEqual(600);
    expect(result.output.markdown.length).toBeLessThanOrEqual(1200);
    expect(result.output.markdown).toContain('[[term:');
    expect(result.output.markdown).toContain('[[kw:');
    expect(result.output.confidence).toBe('medium');
    expect(TASK_SPECS.T6.outputSchema.safeParse(result.output).success).toBe(true);

    // 标记键必须是 canonicalKey，否则 §6.6 的同一性会被破坏（reviewer-llm 指出过）。
    const markerKeys = [...result.output.markdown.matchAll(/\[\[(?:term|kw):([^|\]]+)\|/gu)].map(
      (match) => match[1],
    );
    expect(markerKeys.length).toBeGreaterThan(0);
    for (const key of markerKeys) expect(canonicalKeyOf(key)).toBe(key);
  });

  it('T7 术语简介 ≤60 字；T8 详细 300–600 字', async () => {
    const gateway = mockGateway();
    const brief = await gateway.run('T7', { termKey: '偏导数', label: '偏导数', context: '梯度下降' });
    expect(brief.output.brief.length).toBeLessThanOrEqual(60);

    // 有真实相关概念的词（梯度下降）才产标记；无真实相关的词退化为纯文本（§6.7）
    const detail = await gateway.run('T8', { termKey: '梯度下降', label: '梯度下降', context: '节点' });
    expect(detail.output.markdown.length).toBeGreaterThanOrEqual(300);
    expect(detail.output.markdown.length).toBeLessThanOrEqual(600);
    expect(detail.output.markdown).toContain('[[kw:');
    const plain = await gateway.run('T8', { termKey: '偏导数', label: '偏导数', context: '梯度下降' });
    expect(plain.output.markdown).not.toContain('[[kw:');
  });

  it('T9 别名判定：已存在概念 certain=true，新概念为 null', async () => {
    const result = await mockGateway().run('T9', {
      newLabels: ['梯度下降法', '损失函数'],
      existingNodes: [{ label: '梯度下降', canonicalKey: '梯度下降' }],
    });
    expect(result.output.aliases).toHaveLength(2);
    expect(result.output.aliases[1].existingCanonicalKey).toBeNull();
    expect(result.output.aliases[1].certain).toBe(false);
  });

  it('T10 内容自检：绝对化表述被抓出且 pass=false', async () => {
    const risky = await mockGateway().run('T10', {
      markdown: '这个方法一定有效，保证你学会。',
      confidence: 'low',
    });
    expect(risky.output.pass).toBe(false);
    expect(risky.output.issues.length).toBeGreaterThan(0);

    const clean = await mockGateway().run('T10', {
      markdown: '在满足前提假设时，该方法通常有效。',
      confidence: 'medium',
    });
    expect(clean.output.pass).toBe(true);
  });

  it('同一输入两次运行输出完全一致（确定性）', async () => {
    const input = {
      label: '梯度下降',
      canonicalKey: '梯度下降',
      granularity: 2,
      parentPath: ['机器学习'],
    };
    const a = await mockGateway().run('T6', input);
    const b = await mockGateway().run('T6', input);
    expect(a.output).toEqual(b.output);
    expect(a.output).toEqual(buildMockOutput('T6', input));
  });

  it('mock 调用也记账（token 估算 + mock 标记）', async () => {
    const ledger = {
      entries: [] as Array<{ cacheHit: boolean; mock: boolean }>,
      record(entry: { cacheHit: boolean; mock: boolean }) {
        this.entries.push(entry);
      },
    };
    const gateway = createLlmGateway({
      getSettings: () => ({ ...DEFAULT_SETTINGS, mockMode: true }),
      ledger: ledger as never,
    });
    await gateway.run('T1', { direction: '线性代数' });
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0].mock).toBe(true);
    expect(ledger.entries[0].cacheHit).toBe(false);
  });
});

describe('mock 模式 T1 换一批（M10.4 / OUTLINE-M10 §3.4.4）', () => {
  const labelsOf = (output: { subDirections: Array<{ label: string }> }): string[] => output.subDirections.map((s) => s.label);

  it('excludeLabels 剔掉已看过的；两批拼起来 16 个真实分支不重复', async () => {
    const gateway = mockGateway();
    const first = await gateway.run('T1', { direction: '机器学习' });
    const firstLabels = labelsOf(first.output);
    const second = await gateway.run('T1', { direction: '机器学习', excludeLabels: firstLabels, refreshIndex: 1 });
    const secondLabels = labelsOf(second.output);
    expect(secondLabels).toHaveLength(8);
    expect(secondLabels.filter((label) => firstLabels.includes(label))).toEqual([]);
    expect(new Set([...firstLabels, ...secondLabels]).size).toBe(16);
    // 换批结果同样过契约 schema 与排除校验
    expect(TASK_SPECS.T1.outputSchema.safeParse(second.output).success).toBe(true);
    expect(
      TASK_SPECS.T1.validateOutput?.({ direction: '机器学习', excludeLabels: firstLabels, refreshIndex: 1 }, second.output),
    ).toBeNull();
  });

  it('剩余真实分支不足契约下限 6 个 → 诚实 leaf，不凑数', async () => {
    const gateway = mockGateway();
    const firstLabels = labelsOf((await gateway.run('T1', { direction: '机器学习' })).output);
    const secondLabels = labelsOf(
      (await gateway.run('T1', { direction: '机器学习', excludeLabels: firstLabels, refreshIndex: 1 })).output,
    );
    const twelve = [...firstLabels, ...secondLabels.slice(0, 4)];
    const result = await gateway.run('T1', { direction: '机器学习', excludeLabels: twelve, refreshIndex: 2 });
    expect(result.output.leaf).toBe(true);
    expect(result.output.subDirections).toEqual([]);
  });

  it('16 个真实分支全部看遍 → leaf，且子方向为空数组', async () => {
    const gateway = mockGateway();
    const firstLabels = labelsOf((await gateway.run('T1', { direction: '机器学习' })).output);
    const secondLabels = labelsOf(
      (await gateway.run('T1', { direction: '机器学习', excludeLabels: firstLabels, refreshIndex: 1 })).output,
    );
    const all = [...firstLabels, ...secondLabels];
    const result = await gateway.run('T1', { direction: '机器学习', excludeLabels: all, refreshIndex: 2 });
    expect(result.output.leaf).toBe(true);
    expect(result.output.subDirections).toEqual([]);
  });

  it('首批仍是原来那 8 个（顺序不动，回归旧断言 / e2e）', async () => {
    const gateway = mockGateway();
    // 机器学习前 8 个 = 施工前的原序（§3.4.4「前 8 个保持原样原序」）
    const first = await gateway.run('T1', { direction: '机器学习' });
    expect(labelsOf(first.output)).toEqual(['监督学习', '无监督学习', '深度学习', '强化学习', '模型评估', '特征工程', '正则化', '集成学习']);

    // 第二批 = 剩下 8 个，从 refreshIndex 起环形取（§3.4.4 的 rotation 口径），与首批交集 0
    const second = await gateway.run('T1', { direction: '机器学习', excludeLabels: labelsOf(first.output), refreshIndex: 1 });
    const secondLabels = labelsOf(second.output);
    expect(secondLabels).toHaveLength(8);
    expect([...secondLabels].sort()).toEqual(
      ['半监督学习', '自监督学习', '迁移学习', '联邦学习', '概率图模型', '核方法', '降维', '在线学习'].sort(),
    );
    expect(secondLabels.filter((label) => labelsOf(first.output).includes(label))).toEqual([]);
  });

  it('分类表外的方向仍 leaf（自定义方向的兜底）', async () => {
    const result = await mockGateway().run('T1', { direction: '某个表外方向' });
    expect(result.output.leaf).toBe(true);
    expect(result.output.subDirections).toEqual([]);
  });

  it('同一批号 + 同一排除清单输出确定（可复现、可缓存）', async () => {
    const gateway = mockGateway();
    const input = { direction: '心理学', excludeLabels: ['认知心理学', '发展心理学'], refreshIndex: 1 };
    const a = await gateway.run('T1', input);
    const b = await gateway.run('T1', input);
    expect(a.output).toEqual(b.output);
    expect(labelsOf(a.output)).not.toContain('认知心理学');
    expect(labelsOf(a.output)).not.toContain('发展心理学');
  });
});
