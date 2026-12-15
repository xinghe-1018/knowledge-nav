import { beforeEach, describe, expect, it } from 'vitest';
import type {
  LlmGateway,
  LlmTaskId,
  RunOptions,
  StreamOptions,
  T9Input,
  T9Output,
  TaskContracts,
  TaskResult,
} from '@/services/llm';
import { clearAliasVerdicts } from '@/services/identity';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { DIRECTION_POOL } from '@/lib/demo';
import type { ConceptNode } from '@/types';
import type { TermEntry } from '@/services/termIndex';
import { createConceptNode } from '@/types/factories';
import {
  findExistingTarget,
  inferTargetKind,
  normalizeTargetQuery,
  openTarget,
  parentTokenForLabel,
  readTargetParent,
  suggestTargets,
  TARGET_MAX_LENGTH,
  TARGET_PARENT_POOL_PREFIX,
  TARGET_SUGGESTION_LIMIT,
  writeTargetParent,
} from '@/services/targetEntry';
import { zExportedSettings, zSettings } from '@/types/schemas';
import { toExportedSettings } from '@/types/factories';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';

/**
 * M13 定向直达（OUTLINE-M13）单测：输入归一、层级推断、本地联想、openTarget 落库与设置项兼容。
 */

class FakeT9Gateway implements LlmGateway {
  readonly calls: T9Input[] = [];
  private readonly answers: Map<string, string | null>;

  constructor(answers: Record<string, string | null> = {}) {
    this.answers = new Map(Object.entries(answers));
  }

  async run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    _options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (task !== 'T9') throw new Error('测试网关只实现 T9，收到：' + task);
    const t9Input = input as unknown as T9Input;
    this.calls.push(t9Input);
    const output: T9Output = {
      aliases: t9Input.newLabels.map((newLabel) => ({
        newLabel,
        existingCanonicalKey: this.answers.get(newLabel) ?? null,
        certain: true,
      })),
    };
    return {
      task,
      output: output as unknown as TaskContracts[K]['output'],
      model: 'fake-t9',
      mock: true,
      cacheHit: false,
      attempts: 1,
      repairAttempts: 0,
      usage: { promptTokens: 0, completionTokens: 0 },
      durationMs: 1,
    };
  }

  async runStream<K extends LlmTaskId>(
    _task: K,
    _input: TaskContracts[K]['input'],
    _options: StreamOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    throw new Error('测试网关不支持流式');
  }
}

function seedNode(label: string, options: { kind?: 'keyword' | 'direction'; granularity?: number; visitCount?: number; aliases?: string[] } = {}): ConceptNode {
  const node = createConceptNode({
    label,
    kind: options.kind ?? 'keyword',
    granularity: options.granularity ?? 2,
    canonicalKey: canonicalKeyOf(label),
  });
  useCognitionStore.getState().upsertNode(node);
  if (options.visitCount !== undefined) {
    useCognitionStore.getState().ensureState(node.id);
    useCognitionStore.getState().patchState(node.id, { visitCount: options.visitCount });
  }
  if (options.aliases !== undefined && options.aliases.length > 0) {
    useCognitionStore.getState().upsertNode({ ...node, aliases: options.aliases });
  }
  return node;
}

function allNodes(): ConceptNode[] {
  return Object.values(useCognitionStore.getState().nodes);
}

function termEntry(label: string, key = label): TermEntry {
  return { key, label, nodeIds: [], opened: false, difficulty: 1 };
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  clearAliasVerdicts();
  writeTargetParent('');
});

describe('normalizeTargetQuery（D9 输入护栏）', () => {
  it('空 / 1 字 / 超长 / 纯标点 / 控制字符一律拒绝，并给出明确原因', () => {
    const empty = normalizeTargetQuery('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.reason).toContain('请输入');

    const one = normalizeTargetQuery('a');
    expect(one.ok).toBe(false);
    if (!one.ok) expect(one.reason).toContain('至少输入 2 个字');

    const tooLong = normalizeTargetQuery('学'.repeat(TARGET_MAX_LENGTH + 1));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.reason).toContain('最多');

    const punct = normalizeTargetQuery('！！？？');
    expect(punct.ok).toBe(false);
    if (!punct.ok) expect(punct.reason).toContain('文字或数字');

    const control = normalizeTargetQuery('梯度\u0007下降');
    expect(control.ok).toBe(false);
    if (!control.ok) expect(control.reason).toContain('控制字符');
  });

  it('正常中英混排：折叠空白、保留可读 label、canonicalKey 与归一函数同源', () => {
    const result = normalizeTargetQuery('  梯度   下降  ');
    expect(result).toEqual({ ok: true, label: '梯度 下降', canonicalKey: canonicalKeyOf('梯度 下降') });
    const mixed = normalizeTargetQuery('CS229');
    expect(mixed.ok).toBe(true);
    if (mixed.ok) expect(mixed.canonicalKey).toBe(canonicalKeyOf('cs229'));
  });
});

describe('inferTargetKind（D6 层级推断）', () => {
  it('已有节点沿用原层级；方向池 → 方向；其余 → 知识点', () => {
    const direction = seedNode('计算机', { kind: 'direction', granularity: 0 });
    const concept = seedNode('梯度下降', { kind: 'keyword', granularity: 2 });
    const nodes = useCognitionStore.getState().nodes;

    expect(inferTargetKind('计算机', nodes)).toBe('direction');
    expect(inferTargetKind('梯度下降', nodes)).toBe('concept');
    // 方向池里还没建节点 → 方向
    expect(inferTargetKind('地理学', nodes)).toBe('direction');
    // 自由输入 → 知识点
    expect(inferTargetKind('反向传播', nodes)).toBe('concept');
    // 别名命中既有方向 → 沿用方向
    useCognitionStore.getState().upsertNode({ ...direction, aliases: ['电脑科学'] });
    expect(inferTargetKind('电脑科学', useCognitionStore.getState().nodes)).toBe('direction');
    expect(concept.id).not.toBe(direction.id);
  });
});

describe('suggestTargets（本地联想，0 token）', () => {
  it('空 query / 纯标点 → []', () => {
    expect(suggestTargets({ query: '', nodes: {} })).toEqual([]);
    expect(suggestTargets({ query: '  ', nodes: {} })).toEqual([]);
    expect(suggestTargets({ query: '！！！', nodes: {} })).toEqual([]);
  });

  it('四类来源：已学节点（访问次数降序 → 中文序）→ 方向池 → 术语库 → 末条新建项', () => {
    const a = seedNode('梯度下降', { visitCount: 5 });
    const b = seedNode('梯度提升', { visitCount: 2 });
    const c = seedNode('随机梯度下降', { visitCount: 0 });
    const result = suggestTargets({
      query: '梯度',
      nodes: useCognitionStore.getState().nodes,
      states: useCognitionStore.getState().states,
      terms: [termEntry('梯度消失', 'tici-disappear')],
    });
    expect(result.map((item) => item.source)).toEqual(['node', 'node', 'node', 'term', 'new']);
    expect(result.slice(0, 3).map((item) => item.nodeId)).toEqual([a.id, b.id, c.id]);
    expect(result[0]).toMatchObject({ kind: 'concept', visitCount: 5 });
    expect(result[3]).toMatchObject({ kind: 'term', termKey: 'tici-disappear' });
    expect(result[4]).toMatchObject({ source: 'new', kind: 'concept', label: '梯度', canonicalKey: canonicalKeyOf('梯度') });
    expect(result[4]?.nodeId).toBeUndefined();
  });

  it('同 canonicalKey 去重优先级 node > pool > term；输入就是方向池学科时不再追加新建项', () => {
    const node = seedNode('计算机', { kind: 'keyword', granularity: 2 });
    const result = suggestTargets({
      query: '计算机',
      nodes: useCognitionStore.getState().nodes,
      terms: [termEntry('计算机')],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ source: 'node', nodeId: node.id, label: '计算机' });

    // 池里的学科（还没建节点）：只出方向池一条，新建项与之同键不追加
    const poolOnly = suggestTargets({ query: '物理学', nodes: {}, pool: ['物理学'] });
    expect(poolOnly).toHaveLength(1);
    expect(poolOnly[0]).toMatchObject({ source: 'pool', kind: 'direction', label: '物理学' });
  });

  it('「机器」能匹配「计算机」「机械工程」（子序列/覆盖率），保持中文序', () => {
    const result = suggestTargets({ query: '机器', nodes: {} });
    const labels = result.filter((item) => item.source === 'pool').map((item) => item.label);
    expect(labels).toContain('计算机');
    expect(labels).toContain('机械工程');
    expect(labels).toEqual([...labels].sort((x, y) => x.localeCompare(y, 'zh-Hans-CN')));
    expect(result[result.length - 1]).toMatchObject({ source: 'new', label: '机器', kind: 'concept' });
  });

  it('limit 8：既有条目占 7 条 + 末条新建项；nodeIds 只收后端命中的节点', () => {
    for (let i = 1; i <= 12; i += 1) seedNode('学习' + i, { visitCount: 12 - i });
    const result = suggestTargets({ query: '学习', nodes: useCognitionStore.getState().nodes });
    expect(result).toHaveLength(TARGET_SUGGESTION_LIMIT);
    expect(result[result.length - 1]).toMatchObject({ source: 'new', label: '学习' });
    expect(result.filter((item) => item.source === 'node')).toHaveLength(TARGET_SUGGESTION_LIMIT - 1);

    const hit = seedNode('计算机视觉', { visitCount: 1 });
    const viaBackend = suggestTargets({ query: '机器', nodes: useCognitionStore.getState().nodes, nodeIds: [hit.id] });
    expect(viaBackend[0]).toMatchObject({ source: 'node', nodeId: hit.id, label: '计算机视觉' });
    expect(viaBackend.some((item) => item.source === 'node' && item.label === '机械工程')).toBe(false);
    expect(viaBackend[viaBackend.length - 1]).toMatchObject({ source: 'new', label: '机器' });
  });
});

describe('findExistingTarget / parentTokenForLabel（确定性别名层）', () => {
  it('按 canonicalKey → label 归一 → aliases 找既有节点；父 token 用节点 id 或方向池前缀', () => {
    const node = seedNode('梯度下降');
    useCognitionStore.getState().upsertNode({ ...node, aliases: ['Gradient Descent'] });
    const nodes = useCognitionStore.getState().nodes;

    expect(findExistingTarget('梯度下降', nodes)?.id).toBe(node.id);
    expect(findExistingTarget('Gradient Descent', nodes)?.id).toBe(node.id);
    expect(findExistingTarget('梯度', nodes)).toBeUndefined();

    expect(parentTokenForLabel('梯度下降', nodes)).toBe(node.id);
    expect(parentTokenForLabel('机器学习', nodes)).toBe(TARGET_PARENT_POOL_PREFIX + '机器学习');
  });

  it('归属记忆读写：写空串即清除；无 localStorage 时静默降级', () => {
    // node 测试环境没有 localStorage：读写都不抛错、读到空串
    expect(readTargetParent()).toBe('');
    expect(() => writeTargetParent('pool:机器学习')).not.toThrow();
    expect(readTargetParent()).toBe('');

    // 注入一个最小 Storage，验证读写与写空串即清除
    const memory = new Map<string, string>();
    const fake = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value); },
      removeItem: (key: string) => { memory.delete(key); },
    };
    const holder = globalThis as { localStorage?: typeof fake };
    const previous = holder.localStorage;
    holder.localStorage = fake;
    try {
      writeTargetParent('pool:机器学习');
      expect(readTargetParent()).toBe('pool:机器学习');
      expect(memory.get('kn:target-parent')).toBe('pool:机器学习');
      writeTargetParent('');
      expect(readTargetParent()).toBe('');
      expect(memory.has('kn:target-parent')).toBe(false);
    } finally {
      if (previous === undefined) delete holder.localStorage;
      else holder.localStorage = previous;
    }
    expect(DIRECTION_POOL).toContain('计算机');
  });
});

describe('openTarget（M13.3：复用 identity 三层 + 连父边 + 压内容站）', () => {
  it('同 label 两次 → 只有 1 个节点，第二次 created=false 且 reusedVia=key', async () => {
    const first = await openTarget({ label: '梯度下降', kind: 'concept' });
    expect(first).toMatchObject({ created: true, reusedVia: 'new', parentLinked: false });
    const second = await openTarget({ label: '梯度下降', kind: 'concept' });
    expect(second).toMatchObject({ nodeId: first.nodeId, created: false, reusedVia: 'key' });
    expect(allNodes()).toHaveLength(1);
    const node = useCognitionStore.getState().nodes[first.nodeId]!;
    expect(node).toMatchObject({ label: '梯度下降', kind: 'keyword', granularity: 2, canonicalKey: canonicalKeyOf('梯度下降') });
  });

  it('别名（LLM vs 大语言模型，注入 T9）→ 复用同一 nodeId，并把新 label 追加进 aliases', async () => {
    const existing = seedNode('大语言模型', { kind: 'keyword', granularity: 2 });
    const gateway = new FakeT9Gateway({ LLM: canonicalKeyOf('大语言模型') });
    const result = await openTarget({ label: 'LLM', kind: 'concept', gateway, allowT9: true });
    expect(result).toMatchObject({ nodeId: existing.id, created: false, reusedVia: 't9' });
    expect(allNodes()).toHaveLength(1);
    const node = useCognitionStore.getState().nodes[existing.id]!;
    expect(node.aliases).toContain('LLM');
    expect(gateway.calls).toHaveLength(1);
  });

  it('parentNodeId → parentIds 含父、edges 有且只有 1 条 type=parent、重复调用不新增边', async () => {
    const parent = seedNode('计算机', { kind: 'direction', granularity: 0 });
    const first = await openTarget({ label: '梯度下降', kind: 'concept', parentNodeId: parent.id });
    expect(first.parentLinked).toBe(true);
    const child = useCognitionStore.getState().nodes[first.nodeId]!;
    expect(child.parentIds).toContain(parent.id);
    const parentEdges = () => useCognitionStore.getState().edges.filter((edge) => edge.type === 'parent');
    expect(parentEdges()).toHaveLength(1);
    expect(parentEdges()[0]).toMatchObject({ from: parent.id, to: first.nodeId, type: 'parent' });

    const second = await openTarget({ label: '梯度下降', kind: 'concept', parentNodeId: parent.id });
    expect(second).toMatchObject({ nodeId: first.nodeId, created: false, parentLinked: true });
    expect(parentEdges()).toHaveLength(1);
    expect(useCognitionStore.getState().nodes[first.nodeId]!.parentIds.filter((id) => id === parent.id)).toHaveLength(1);
  });

  it('不写测量证据、不改 mastery：不产生 quiz 会话 / 自述 / 带 delta 的证据', async () => {
    const result = await openTarget({ label: '反向传播', kind: 'concept' });
    const store = useCognitionStore.getState();
    const state = store.states[result.nodeId];
    expect(state?.mastery ?? 'unknown').toBe('unknown');
    expect((state?.evidence ?? []).filter((item) => item.delta !== undefined)).toHaveLength(0);
    expect(Object.keys(store.quizSessions)).toHaveLength(0);
    expect(store.selfReports).toHaveLength(0);
  });

  it('viewStore 栈深 +1；连开同一节点两次只 +1（同站不重压）', async () => {
    const first = await openTarget({ label: '反向传播', kind: 'concept' });
    expect(useViewStore.getState().stack).toHaveLength(1);
    expect(useViewStore.getState().stack[0]).toMatchObject({ type: 'node-content', nodeId: first.nodeId });
    await openTarget({ label: '反向传播', kind: 'concept' });
    expect(useViewStore.getState().stack).toHaveLength(1);

    await openTarget({ label: '梯度下降', kind: 'concept' });
    expect(useViewStore.getState().stack).toHaveLength(2);
  });

  it('非法 label 抛错且不建节点；kind 决定新节点层级；既有节点不因本次 kind 被改', async () => {
    useViewStore.getState().resetStack();
    await expect(openTarget({ label: 'a', kind: 'concept' })).rejects.toThrow('至少输入 2 个字');
    await expect(openTarget({ label: '！！', kind: 'concept' })).rejects.toThrow();
    expect(allNodes()).toHaveLength(0);

    const dir = await openTarget({ label: '机器学习', kind: 'direction' });
    const dirNode = useCognitionStore.getState().nodes[dir.nodeId]!;
    expect(dirNode).toMatchObject({ kind: 'direction', granularity: 0 });

    const existing = seedNode('梯度下降', { kind: 'keyword', granularity: 2 });
    const reused = await openTarget({ label: '梯度下降', kind: 'direction' });
    expect(reused).toMatchObject({ nodeId: existing.id, created: false });
    const kept = useCognitionStore.getState().nodes[existing.id]!;
    expect(kept).toMatchObject({ kind: 'keyword', granularity: 2 });
  });
});

describe('设置项 entryDirectEnabled（M13.5 / D10）', () => {
  it('默认 true；zSettings 缺省补 true；导出字段为 optional（旧导出仍可解析）', () => {
    expect(DEFAULT_SETTINGS.entryDirectEnabled).toBe(true);
    const { entryDirectEnabled: _direct, ...withoutField } = DEFAULT_SETTINGS;
    void _direct;
    const parsed = zSettings.parse(withoutField);
    expect(parsed.entryDirectEnabled).toBe(true);

    const exported = toExportedSettings(DEFAULT_SETTINGS);
    expect(exported.entryDirectEnabled).toBe(true);
    expect(zExportedSettings.parse(exported)).toEqual(exported);

    // 旧版本导出没有这个字段：仍能解析（strictObject + optional），不会被拒
    const { entryDirectEnabled: _omitted, ...legacy } = exported;
    void _omitted;
    const legacyParsed = zExportedSettings.parse(legacy);
    expect(legacyParsed.entryDirectEnabled).toBeUndefined();

    // 反向：把整份 zSettings 塞进导出 schema 仍应被拒（导出 schema 是 strictObject）
    expect(() => zExportedSettings.parse(DEFAULT_SETTINGS)).toThrow();
  });
});
