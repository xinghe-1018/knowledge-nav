import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentSourceDraft,
  LlmGateway,
  LlmTaskId,
  RunOptions,
  T6Input,
  T6Output,
  T10Output,
  TaskContracts,
  TaskResult,
} from '@/services/llm';
import type { StreamOptions } from '@/services/llm/gateway';
import { createConceptNode, createUserNodeState } from '@/types/factories';
import type { ConceptNode } from '@/types';
import { useCognitionStore } from '@/stores/cognitionStore';
import { EXAMPLE_VERSION } from '@/lib/constants';
import {
  buildNodeContentInput,
  correctionsOf,
  ensureNodeContent,
  generateNodeContent,
  parentPathOf,
} from '@/services/nodeContent';

/** T6/T10 假网关：记录输入、按 label 造内容；T10 只报一条 overclaim。 */
class FakeContentGateway implements LlmGateway {
  readonly calls: Array<{ task: LlmTaskId; input: unknown }> = [];
  readonly signals: Array<AbortSignal | undefined> = [];
  onRun?: (task: LlmTaskId) => void;
  readonly deltas: string[][] = [];
  failWith?: Error;

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    this.calls.push({ task, input });
    this.signals.push(_options?.signal);
    this.onRun?.(task);
    if (this.failWith !== undefined) throw this.failWith;
    const output = task === 'T6' ? this.t6(input as unknown as T6Input) : this.t10();
    return this.result(task, output as unknown as TaskContracts[K]['output'], false);
  }

  async runStream<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: StreamOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    this.calls.push({ task, input });
    this.signals.push(options.signal);
    this.onRun?.(task);
    if (this.failWith !== undefined) throw this.failWith;
    const output = this.t6(input as unknown as T6Input);
    const chunks: string[] = [];
    const markdown = output.markdown;
    for (let end = Math.ceil(markdown.length / 3); end <= markdown.length; end += Math.ceil(markdown.length / 3)) {
      chunks.push(markdown.slice(0, Math.min(end, markdown.length)));
    }
    if (chunks[chunks.length - 1] !== markdown) chunks.push(markdown);
    this.deltas.push(chunks);
    for (const snapshot of chunks) options.onDelta(snapshot);
    return this.result(task, output as unknown as TaskContracts[K]['output'], false);
  }

  private result<K extends LlmTaskId>(task: K, output: TaskContracts[K]['output'], cacheHit: boolean): TaskResult<TaskContracts[K]['output']> {
    return {
      task,
      output,
      model: 'fake-content',
      mock: true,
      cacheHit,
      attempts: 1,
      repairAttempts: 0,
      usage: { promptTokens: 0, completionTokens: 0 },
      durationMs: 1,
    };
  }

  private t6(input: T6Input): T6Output {
    const sources: ContentSourceDraft[] = [
      { title: input.label + ' 教材条目', type: 'textbook' },
      { title: input.label + ' 官方文档', type: 'docs', url: 'https://example.com/' + input.canonicalKey },
    ];
    return {
      markdown: '# ' + input.label + '\n\n' + '这是关于'.repeat(150),
      sources,
      confidence: input.label.includes('药') ? 'low' : 'medium',
      // 辅助理解的例子（m07570）：真实 T6 必须给，假网关也照契约产出
      example: {
        kind: 'analogy',
        title: '把「' + input.label + '」想成一个收纳盒',
        body: '先看它装什么，再看怎么用，最后看它装不下的东西。',
      },
    };
  }

  private t10(): T10Output {
    return {
      issues: [{ type: 'overclaim', span: '这是关于', suggestion: '补一句适用条件' }],
      pass: false,
    };
  }
}

function addNode(label: string, overrides: Partial<ConceptNode> = {}): ConceptNode {
  const node = { ...createConceptNode({ label, kind: 'keyword', granularity: 2 }), id: 'node-' + label, ...overrides };
  useCognitionStore.getState().upsertNode(node);
  return node;
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
});

describe('parentPathOf / correctionsOf', () => {
  it('沿 parentIds 向上取标签路径，最多 6 层且去环', () => {
    const root = addNode('机器学习');
    const mid = addNode('监督学习', { parentIds: [root.id, 'missing'] });
    const leaf = addNode('梯度下降', { parentIds: [mid.id, root.id] });
    const nodes = useCognitionStore.getState().nodes;
    expect(parentPathOf(leaf.id, nodes)).toEqual(['监督学习', '机器学习']);
    expect(parentPathOf(root.id, nodes)).toEqual([]);

    // 环形父引用不应死循环
    const a = addNode('A', { parentIds: ['node-B'] });
    const b = addNode('B', { parentIds: [a.id] });
    const cyclic = useCognitionStore.getState().nodes;
    expect(parentPathOf(a.id, cyclic).length).toBeLessThanOrEqual(2);
    expect(b.id).toBe('node-B');
  });

  it('correctionsOf 只取 correction 证据的 detail', () => {
    expect(correctionsOf(undefined)).toEqual([]);
    const state = {
      ...createUserNodeState('n'),
      evidence: [
        { source: 'correction' as const, at: 1, detail: '第 2 段把监督学习写成了无监督' },
        { source: 'quiz' as const, at: 2, detail: '小测：答对' },
        { source: 'correction' as const, at: 3, detail: '   ' },
      ],
    };
    expect(correctionsOf(state)).toEqual(['第 2 段把监督学习写成了无监督']);
  });

  it('buildNodeContentInput 带上真实 parentPath、userState 与 corrections', () => {
    const root = addNode('机器学习');
    const node = addNode('梯度下降', { parentIds: [root.id], canonicalKey: '梯度下降' });
    const state = {
      ...createUserNodeState(node.id),
      mastery: 'blurry' as const,
      exposure: 'seen' as const,
      evidence: [{ source: 'correction' as const, at: 1, detail: '学习率那段不准' }],
    };
    const input = buildNodeContentInput(node, state, useCognitionStore.getState().nodes);
    expect(input.label).toBe('梯度下降');
    expect(input.parentPath).toEqual(['机器学习']);
    expect(input.userState).toEqual({ mastery: 'blurry', exposure: 'seen' });
    expect(input.corrections).toEqual(['学习率那段不准']);
  });
});

describe('ensureNodeContent（懒生成 + 缓存）', () => {
  it('首次生成：调 T6、sources 补 verified=false、内容写回节点', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    const result = await ensureNodeContent(node.id, { gateway, now: () => 1_700_000_000_000 });

    expect(result.generated).toBe(true);
    expect(result.cacheHit).toBe(false);
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6']);
    expect(result.content.sources.every((source) => source.verified === false)).toBe(true);
    expect(result.content.cachedAt).toBe(1_700_000_000_000);
    expect(result.content.example).toMatchObject({ kind: 'analogy', v: EXAMPLE_VERSION });
    expect(useCognitionStore.getState().nodes[node.id]?.content?.markdown).toBe(result.content.markdown);
  });

  it('已有内容且未 force：直接返回，不再调 T6', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    await ensureNodeContent(node.id, { gateway });
    const second = await ensureNodeContent(node.id, { gateway });
    expect(second.generated).toBe(false);
    expect(gateway.calls).toHaveLength(1);
  });

  it('老内容没有例子（m07570）时当作过期：重生成一次补上', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    // 模拟 m07570 之前生成的内容：字段都存在，唯独没有 example
    useCognitionStore.getState().upsertNode({
      ...node,
      content: { markdown: '# 旧内容', sources: [], confidence: 'medium', cachedAt: 1 },
    });
    const result = await ensureNodeContent(node.id, { gateway });
    expect(result.generated).toBe(true);
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6']);
    expect(result.content.example?.title).toContain('收纳盒');
    expect(useCognitionStore.getState().nodes[node.id]?.content?.example).toBeDefined();
  });

  it('例子是旧规则生成的（v 偏低，m07570 反馈）也当作过期：重生成换成新例子', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    useCognitionStore.getState().upsertNode({
      ...node,
      content: {
        markdown: '# 旧内容',
        sources: [],
        confidence: 'medium',
        cachedAt: 1,
        example: { kind: 'case', title: '旧例子', body: '一段事实陈述，不算例子。', v: 1 },
      },
    });
    const result = await ensureNodeContent(node.id, { gateway });
    expect(result.generated).toBe(true);
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6']);
    expect(result.content.example?.v).toBe(EXAMPLE_VERSION);
    expect(result.content.example?.title).not.toBe('旧例子');
  });

  it('force=true 时重生成（用户点重新生成 / 纠错后）', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    await ensureNodeContent(node.id, { gateway });
    const again = await ensureNodeContent(node.id, { gateway, force: true });
    expect(again.generated).toBe(true);
    expect(gateway.calls).toHaveLength(2);
  });

  it('节点不存在时抛中文错误', async () => {
    const gateway = new FakeContentGateway();
    await expect(ensureNodeContent('missing-node', { gateway })).rejects.toThrow('节点不存在');
  });

  it('signal 传给 T6 与 T10 自检', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('用药剂量');
    const controller = new AbortController();
    await ensureNodeContent(node.id, { gateway, signal: controller.signal });
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6', 'T10']);
    expect(gateway.signals).toEqual([controller.signal, controller.signal]);
  });

  it('已取消的请求不调用模型，也不写回节点', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    const controller = new AbortController();
    controller.abort();
    await expect(ensureNodeContent(node.id, { gateway, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(gateway.signals).toHaveLength(0);
    expect(useCognitionStore.getState().nodes[node.id]?.content).toBeUndefined();
  });
});

describe('内容护栏与 T10 自检（§8）', () => {
  it('高风险领域强制 disputed，并因 disputed 触发 T10；issues 如实返回、正文不改写', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('用药剂量');
    const result = await generateNodeContent(node.id, { gateway });

    expect(result.content.disputed).toBe(true);
    expect(result.selfChecked).toBe(true);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.type).toBe('overclaim');
    // T10 不改写正文：正文仍是 T6 原文
    expect(result.content.markdown.startsWith('# 用药剂量')).toBe(true);
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6', 'T10']);
    const saved = useCognitionStore.getState().nodes[node.id]?.content;
    expect(saved?.markdown).toBe(result.content.markdown);
  });

  it('普通领域且 confidence 非 low：不跑 T10', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    const result = await generateNodeContent(node.id, { gateway });
    expect(result.selfChecked).toBe(false);
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6']);
  });

  it('T6 失败原样上抛（不吞成空内容）', async () => {
    const gateway = new FakeContentGateway();
    gateway.failWith = Object.assign(new Error('模型不可用'), { code: 'network' });
    const node = addNode('梯度下降');
    await expect(generateNodeContent(node.id, { gateway })).rejects.toMatchObject({ code: 'network' });
    expect(useCognitionStore.getState().nodes[node.id]?.content).toBeUndefined();
  });
});

describe('流式生成（runStream）', () => {
  it('onDelta 收到渐进快照，最后一个快照等于最终正文', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('梯度下降');
    const snapshots: string[] = [];
    const result = await generateNodeContent(node.id, {
      gateway,
      onDelta: (snapshot) => snapshots.push(snapshot),
    });
    expect(snapshots.length).toBeGreaterThan(1);
    expect(snapshots[snapshots.length - 1]).toBe(result.content.markdown);
    expect(gateway.deltas).toHaveLength(1);
    // 快照必须是前缀（不是随机片段）
    for (let index = 1; index < snapshots.length; index += 1) {
      expect(snapshots[index]!.startsWith(snapshots[index - 1]!)).toBe(true);
    }
  });

  it('流式中途取消：T6 返回后不跑自检，也不写回节点', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('用药剂量');
    const controller = new AbortController();
    await expect(
      generateNodeContent(node.id, {
        gateway,
        signal: controller.signal,
        onDelta: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6']);
    expect(useCognitionStore.getState().nodes[node.id]?.content).toBeUndefined();
  });

  it('T10 自检期间取消：不把未经完成自检的内容写回', async () => {
    const gateway = new FakeContentGateway();
    const node = addNode('用药剂量');
    const controller = new AbortController();
    gateway.onRun = (task) => {
      if (task === 'T10') controller.abort();
    };
    await expect(ensureNodeContent(node.id, { gateway, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(gateway.calls.map((call) => call.task)).toEqual(['T6', 'T10']);
    expect(useCognitionStore.getState().nodes[node.id]?.content).toBeUndefined();
  });
});
