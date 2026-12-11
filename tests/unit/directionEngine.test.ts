import { describe, expect, it } from 'vitest';
import { entryRefreshShortcut, generateSubDirections } from '@/services/directionEngine';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import type { LlmGateway, T1Input, T1Output } from '@/services/llm';

/** 造一批合法 T1 输出（canonicalKey 由 label 归一化，契约要求）。 */
function output(labels: string[], leaf = false): T1Output {
  return {
    subDirections: leaf
      ? []
      : labels.map((label) => ({ label, canonicalKey: canonicalKeyOf(label), summary: label + ' 的简介', granularity: 1 as const })),
    leaf,
  };
}

interface Recorded {
  input: T1Input;
  bypassCache: boolean | undefined;
  signal: AbortSignal | undefined;
}

/** 按调用次序返回预设输出的假网关（只实现 run，足够本模块用）。 */
function fakeGateway(responses: T1Output[]): { gateway: LlmGateway; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const gateway = {
    async run(_task: string, input: T1Input, options?: { bypassCache?: boolean; signal?: AbortSignal }) {
      calls.push({ input, bypassCache: options?.bypassCache, signal: options?.signal });
      const out = responses[Math.min(calls.length - 1, responses.length - 1)]!;
      return {
        task: 'T1' as const,
        output: out,
        model: 'test-model',
        mock: true,
        cacheHit: false,
        attempts: 1,
        repairAttempts: 0,
        usage: { promptTokens: 0, completionTokens: 0 },
        durationMs: 0,
      };
    },
  } as unknown as LlmGateway;
  return { gateway, calls };
}

const BATCH_A = ['监督学习', '无监督学习', '强化学习', '半监督学习', '迁移学习', '联邦学习', '深度学习', '表征学习'];
const BATCH_B = ['对比学习', '自监督学习', '元学习', '多任务学习', '在线学习', '增量学习', '集成学习', '概率图模型'];

function params(over: Partial<Parameters<typeof generateSubDirections>[0]> = {}) {
  return { direction: '机器学习', depth: 0, maxDepth: 3, refreshIndex: 0, excludeLabels: [] as string[], ...over };
}

describe('generateSubDirections（M10.4 / OUTLINE-M10 §3.4.5）', () => {
  it('首批：不传 exclude / previous，只调一次且不 bypass 缓存（与施工前一致）', async () => {
    const { gateway, calls } = fakeGateway([output(BATCH_A)]);
    const batch = await generateSubDirections(params(), { gateway });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.bypassCache).toBe(false);
    expect(calls[0]!.input.excludeLabels).toEqual([]);
    expect(calls[0]!.input.refreshIndex).toBe(0);
    expect(batch.regenerated).toBe(false);
    expect(batch.exhausted).toBe(false);
    expect(batch.shownLabels).toEqual(BATCH_A);
    expect(batch.output.subDirections.length).toBe(8);
  });

  it('换一批：excludeLabels / refreshIndex 原样透给 T1', async () => {
    const { gateway, calls } = fakeGateway([output(BATCH_B)]);
    const batch = await generateSubDirections(params({ excludeLabels: BATCH_A, refreshIndex: 1 }), { gateway });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input.excludeLabels).toEqual(BATCH_A);
    expect(calls[0]!.input.refreshIndex).toBe(1);
    expect(batch.shownLabels).toEqual(BATCH_B);
  });

  it('新批与上一批交集 ≥3 → 自动重试一次，第二次必须 bypassCache 且并入上一批排除（H5 同款）', async () => {
    const overlap = ['监督学习', '无监督学习', '强化学习', '半监督学习', '迁移学习', '联邦学习', '深度学习', '表征学习'];
    const { gateway, calls } = fakeGateway([output(overlap), output(BATCH_B)]);
    const batch = await generateSubDirections(
      params({ excludeLabels: BATCH_A.slice(0, 3), previousLabels: BATCH_A, refreshIndex: 1 }),
      { gateway },
    );
    expect(calls).toHaveLength(2);
    // 第一次不 bypass，第二次必须 bypass —— 否则 (direction,depth,maxDepth,r,x) 同键会命中第一次的缓存
    expect(calls[0]!.bypassCache).toBe(false);
    expect(calls[1]!.bypassCache).toBe(true);
    expect(calls[1]!.input.excludeLabels).toEqual([...BATCH_A.slice(0, 3), ...BATCH_A]);
    expect(batch.regenerated).toBe(true);
    expect(batch.exhausted).toBe(false);
    expect(batch.shownLabels).toEqual(BATCH_B);
  });

  it('交集 <3 不重试（只调一次）', async () => {
    // 与上一批只重合 2 个（< 3），不该触发重试
    const nearly = [...BATCH_B.slice(0, 6), ...BATCH_A.slice(0, 2)];
    const { gateway, calls } = fakeGateway([output(nearly)]);
    const batch = await generateSubDirections(params({ previousLabels: BATCH_A, refreshIndex: 1 }), { gateway });
    expect(calls).toHaveLength(1);
    expect(batch.regenerated).toBe(false);
  });

  it('重试只一次：第二次仍与上一批重合也不再多问，本地过滤兜底', async () => {
    const overlapAll = BATCH_A;
    const { gateway, calls } = fakeGateway([output(overlapAll), output(overlapAll)]);
    const batch = await generateSubDirections(
      params({ excludeLabels: BATCH_A.slice(0, 3), previousLabels: BATCH_A, refreshIndex: 1 }),
      { gateway },
    );
    expect(calls).toHaveLength(2);
    // 8 个全命中 banned → 过滤后 0 < 6 → exhausted
    expect(batch.exhausted).toBe(true);
    expect(batch.output).toEqual({ subDirections: [], leaf: true });
    expect(batch.shownLabels).toEqual([]);
  });

  it('模型漏了排除规则：本地过滤后不足 6 个 → exhausted（不硬抛错，诚实收尾）', async () => {
    const leaked = ['监督学习', '监督学习', '无监督学习', '强化学习', '半监督学习', '迁移学习', '联邦学习', '深度学习'];
    const { gateway, calls } = fakeGateway([output(leaked)]);
    const batch = await generateSubDirections(
      params({ excludeLabels: ['监督学习', '无监督学习', '强化学习', '半监督学习'], refreshIndex: 1 }),
      { gateway },
    );
    expect(calls).toHaveLength(1);
    expect(batch.exhausted).toBe(true);
    expect(batch.output.leaf).toBe(true);
    expect(batch.output.subDirections).toEqual([]);
  });

  it('本地过滤：返回批里绝不含 exclude / previous 的 label，过滤后够 6 个就正常返回', async () => {
    const mixed = ['监督学习', '无监督学习', ...BATCH_B];
    const { gateway } = fakeGateway([output(mixed)]);
    const batch = await generateSubDirections(
      params({ excludeLabels: ['监督学习', '无监督学习'], refreshIndex: 1 }),
      { gateway },
    );
    expect(batch.exhausted).toBe(false);
    expect(batch.shownLabels).toEqual(BATCH_B);
  });

  it('模型说 leaf → 原样透传，不算 exhausted（UI 显示「已到合适粒度」）', async () => {
    const { gateway, calls } = fakeGateway([output([], true)]);
    const batch = await generateSubDirections(params(), { gateway });
    expect(calls).toHaveLength(1);
    expect(batch.output.leaf).toBe(true);
    expect(batch.exhausted).toBe(false);
    expect(batch.shownLabels).toEqual([]);
  });

  it('重试后仍与上一批有交集 → 本地过滤保证返回批与历史 disjoint（不靠模型自觉）', async () => {
    // 第二次仍带回 3 个上一批 label（≥3，但只重试一次）
    const stillOverlap = [...BATCH_A.slice(0, 3), ...BATCH_B];
    const { gateway, calls } = fakeGateway([output(BATCH_A), output(stillOverlap)]);
    const batch = await generateSubDirections(
      params({ excludeLabels: BATCH_A, previousLabels: BATCH_A, refreshIndex: 1 }),
      { gateway },
    );
    expect(calls).toHaveLength(2);
    expect(batch.regenerated).toBe(true);
    expect(batch.exhausted).toBe(false);
    // 3 个重合被剔掉，剩 8 个 ≥ 6 → 正常返回，且与历史零交集
    expect(batch.shownLabels).toEqual(BATCH_B);
    expect(batch.shownLabels.filter((label) => BATCH_A.includes(label))).toEqual([]);
  });

  it('signal 透传给 gateway（切方向 / 卸载时能 abort 旧批）', async () => {
    const { gateway, calls } = fakeGateway([output(BATCH_A)]);
    const controller = new AbortController();
    await generateSubDirections(params({ signal: controller.signal }), { gateway });
    expect(calls[0]!.signal).toBe(controller.signal);
  });

  it('重试后模型说 leaf 也原样透传', async () => {
    const overlap = [...BATCH_A];
    const { gateway, calls } = fakeGateway([output(overlap), output([], true)]);
    const batch = await generateSubDirections(
      params({ previousLabels: BATCH_A, refreshIndex: 1 }),
      { gateway },
    );
    expect(calls).toHaveLength(2);
    expect(batch.regenerated).toBe(true);
    expect(batch.exhausted).toBe(false);
    expect(batch.output.leaf).toBe(true);
  });
});

describe('R 快捷键判定 entryRefreshShortcut（M10.4 / §3.4.6）', () => {
  it('顶层未选方向：R → 换顶层批次', () => {
    expect(entryRefreshShortcut({ key: 'r', step: 1, hasDirection: false, typing: false })).toBe('top');
    expect(entryRefreshShortcut({ key: 'R', step: 1, hasDirection: false, typing: false })).toBe('top');
  });

  it('已进子方向层：R → 换子方向批', () => {
    expect(entryRefreshShortcut({ key: 'r', step: 1, hasDirection: true, typing: false })).toBe('sub');
  });

  it('焦点在输入框（自定义方向）时不触发', () => {
    expect(entryRefreshShortcut({ key: 'r', step: 1, hasDirection: false, typing: true })).toBeNull();
    expect(entryRefreshShortcut({ key: 'r', step: 1, hasDirection: true, typing: true })).toBeNull();
  });

  it('第 2 步 / 其它按键不响应', () => {
    expect(entryRefreshShortcut({ key: 'r', step: 2, hasDirection: true, typing: false })).toBeNull();
    expect(entryRefreshShortcut({ key: 'e', step: 1, hasDirection: true, typing: false })).toBeNull();
    expect(entryRefreshShortcut({ key: 'Enter', step: 1, hasDirection: true, typing: false })).toBeNull();
  });
});
