import { describe, expect, it } from 'vitest';
import {
  buildExportBundle,
  exportFileName,
  sha256Hex,
  stableStringify,
  verifyExportBundle,
} from '@/services/persistence/exportImport';
import type { CognitionSnapshot } from '@/services/persistence/db';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';
import { createConceptNode, createUserNodeState, toExportedSettings } from '@/types/factories';
import type { Settings, ViewStackEntry } from '@/types';

function makeSettings(): Settings {
  return { ...DEFAULT_SETTINGS, apiKey: 'sk-test-secret-123', model: 'deepseek-chat' };
}

function makeSnapshot(): CognitionSnapshot {
  const gradient = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
  gradient.content = {
    markdown: '梯度下降是最小化损失函数的迭代法。',
    sources: [],
    confidence: 'high',
    cachedAt: 1000,
  };
  const learningRate = createConceptNode({ label: '学习率', kind: 'keyword', granularity: 2 });
  const state = createUserNodeState(gradient.id);
  state.exposure = 'studied';
  state.mastery = 'understood';
  state.confidence = 0.76;
  state.theta = 200;
  state.visitCount = 3;
  state.lastVisitedAt = 1000;
  state.evidence = [{ source: 'behavior', at: 1000, detail: '打开节点内容页' }];

  return {
    nodes: { [gradient.id]: gradient, [learningRate.id]: learningRate },
    edges: [{ from: gradient.id, to: learningRate.id, type: 'related' }],
    states: { [gradient.id]: state },
    batches: {},
    quizSessions: {},
    selfReports: [],
  };
}

const viewStack: ViewStackEntry[] = [
  { viewId: 'view-1', type: 'node-content', nodeId: 'n1', scrollTop: 120, enteredAt: 1000 },
];

describe('stableStringify', () => {
  it('键排序、无空白，undefined 字段按 JSON 语义略过', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [3, undefined] } })).toBe('{"a":{"c":[3,null],"d":2},"b":1}');
    expect(stableStringify({ x: 1, y: undefined })).toBe('{"x":1}');
    expect(stableStringify([undefined, null, 'a'])).toBe('[null,null,\"a\"]');
  });

  it('同一对象不同键序序列化一致', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });
});

describe('sha256Hex', () => {
  it('与已知 SHA-256 向量一致', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('buildExportBundle', () => {
  it('导出只含学习数据：没有 settings 键，也没有 apiKey 字面值（m10449）', async () => {
    const settings = makeSettings();
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(settings.apiKey);
    expect(text).not.toContain('"settings"');
    expect(Object.keys(bundle)).not.toContain('settings');
    // 学习数据一样不少：节点与正文、边、掌握状态、视图栈（用户画像/自述走 selfReports）
    expect(bundle.nodes).toHaveLength(2);
    expect(bundle.nodes.some((node) => node.content !== undefined)).toBe(true);
    expect(bundle.edges).toHaveLength(1);
    expect(bundle.states).toHaveLength(1);
    expect(bundle.viewStack).toEqual(viewStack);
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('checksum 能通过 verify，且与 stableStringify 重算一致', async () => {
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const result = await verifyExportBundle(JSON.parse(JSON.stringify(bundle)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.checksum).toBe(bundle.checksum);
  });

  it('includeContent=false 剥掉 node.content，默认保留', async () => {
    const snapshot = makeSnapshot();
    const withContent = await buildExportBundle(snapshot, viewStack);
    expect(
      withContent.nodes.every((node) => node.content === undefined || node.content.markdown.length > 0),
    ).toBe(true);
    expect(withContent.nodes.some((node) => node.content !== undefined)).toBe(true);

    const stripped = await buildExportBundle(snapshot, viewStack, { includeContent: false });
    expect(stripped.nodes.every((node) => node.content === undefined)).toBe(true);
    expect(stripped.nodes).toHaveLength(withContent.nodes.length);
  });
});

describe('verifyExportBundle', () => {
  it('改一个字节 → checksum 失败', async () => {
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const tampered = {
      ...bundle,
      nodes: bundle.nodes.map((node, index) =>
        index === 0 ? { ...node, label: node.label + '!' } : node,
      ),
    };
    const result = await verifyExportBundle(tampered);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('checksum');
    expect(result.message).toContain('校验和');
  });

  it('只改 checksum 本身 → 同样失败', async () => {
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const result = await verifyExportBundle({ ...bundle, checksum: '0'.repeat(64) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('checksum');
  });

  it('不支持的 schemaVersion 给明确中文提示', async () => {
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const result = await verifyExportBundle({ ...bundle, schemaVersion: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('version');
    expect(result.message).toContain('仅支持 schemaVersion 1');
  });

  it('旧导出文件（带 settings）仍校验通过：字段保留供重算，导入时忽略（m10449 向后兼容）', async () => {
    const bundle = await buildExportBundle(makeSnapshot(), viewStack);
    const { checksum, ...payload } = bundle;
    void checksum;
    // 模拟旧版本口径：把设置塞回去，并按「含 settings」重算校验和
    const legacyPayload = { ...payload, settings: toExportedSettings(makeSettings()) };
    const legacyFile = { ...legacyPayload, checksum: await sha256Hex(stableStringify(legacyPayload)) };
    const result = await verifyExportBundle(JSON.parse(JSON.stringify(legacyFile)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.settings?.model).toBe('deepseek-chat');
    expect(result.bundle.nodes).toHaveLength(2);
  });

  it('结构不合法 → schema 错误', async () => {
    const result = await verifyExportBundle({ schemaVersion: 1, checksum: 'x' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('schema');
  });
});

describe('exportFileName', () => {
  it('按本地时间生成 knowledge-nav-YYYYMMDD-HHmm.json（§9.8）', () => {
    expect(exportFileName(new Date(2026, 11, 8, 9, 5).getTime())).toBe('knowledge-nav-20261208-0905.json');
    expect(exportFileName(new Date(2026, 0, 1, 0, 0).getTime())).toBe('knowledge-nav-20260101-0000.json');
  });
});
