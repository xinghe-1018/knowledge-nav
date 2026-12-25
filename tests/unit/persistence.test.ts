import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_RETAIN_COUNT,
  KnowledgeNavDb,
  clearWorkspace,
  readWorkspace,
  writeWorkspace,
  db as globalDb,
  type CognitionSnapshot,
} from '@/services/persistence/db';
import { flushWorkspaceNow, restoreWorkspace, startAutoSave } from '@/services/persistence/autoSave';
import { applyOverwrite, listBackups, restoreFromBackup } from '@/services/persistence/mergeEngine';
import { buildExportBundle } from '@/services/persistence/exportImport';
import { useCognitionStore } from '@/stores/cognitionStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import { useViewStore } from '@/stores/viewStore';
import { createConceptNode, createUserNodeState, toExportedSettings } from '@/types/factories';
import type { Settings, ViewStackEntry } from '@/types';

let dbSeq = 0;
const createdDatabases: KnowledgeNavDb[] = [];

function makeDb(): KnowledgeNavDb {
  dbSeq += 1;
  const instance = new KnowledgeNavDb('kn-persist-test-' + dbSeq);
  createdDatabases.push(instance);
  return instance;
}

function snapshotWith(labels: string[]): CognitionSnapshot {
  const snapshot: CognitionSnapshot = {
    nodes: {},
    edges: [],
    states: {},
    batches: {},
    quizSessions: {},
    selfReports: [],
  };
  for (const label of labels) {
    const node = createConceptNode({ label, kind: 'keyword', granularity: 2 });
    snapshot.nodes[node.id] = node;
    snapshot.states[node.id] = createUserNodeState(node.id);
  }
  return snapshot;
}

function makeSettings(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...patch };
}

const viewStack: ViewStackEntry[] = [
  { viewId: 'v1', type: 'node-content', nodeId: 'n-a', scrollTop: 321, enteredAt: 111 },
  { viewId: 'v2', type: 'tree', scrollTop: 0, enteredAt: 222 },
];

async function wipeGlobalDb(): Promise<void> {
  await globalDb.transaction(
    'rw',
    [
      globalDb.nodes,
      globalDb.edges,
      globalDb.states,
      globalDb.batches,
      globalDb.quizSessions,
      globalDb.selfReports,
      globalDb.viewStack,
      globalDb.settings,
      globalDb.meta,
      globalDb.backups,
    ],
    async () => {
      await Promise.all([
        globalDb.nodes.clear(),
        globalDb.edges.clear(),
        globalDb.states.clear(),
        globalDb.batches.clear(),
        globalDb.quizSessions.clear(),
        globalDb.selfReports.clear(),
        globalDb.viewStack.clear(),
        globalDb.settings.clear(),
        globalDb.meta.clear(),
        globalDb.backups.clear(),
      ]);
    },
  );
}

beforeEach(async () => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useSettingsStore.getState().reset();
});

describe('db / loadWorkspace / writeWorkspace', () => {
  it('全量写入后能读回，自增 seq 被剥掉、viewStack.scrollTop 原样保留', async () => {
    const instance = makeDb();
    const snapshot = snapshotWith(['梯度下降']);
    const nodeId = Object.keys(snapshot.nodes)[0]!;
    snapshot.edges.push({ from: nodeId, to: 'other', type: 'related' });
    const settings = makeSettings({ model: 'deepseek-reasoner' });

    await writeWorkspace(instance, snapshot, settings, viewStack);
    const loaded = await readWorkspace(instance);

    expect(Object.keys(loaded.snapshot.nodes)).toHaveLength(1);
    expect(loaded.snapshot.edges).toHaveLength(1);
    expect(loaded.snapshot.edges[0]).not.toHaveProperty('seq');
    expect(loaded.viewStack).toHaveLength(2);
    expect(loaded.viewStack[0]?.scrollTop).toBe(321);
    expect(loaded.viewStack[0]).not.toHaveProperty('seq');
    expect(loaded.settings?.model).toBe('deepseek-reasoner');
    expect(typeof loaded.lastSavedAt).toBe('number');
    await instance.delete();
  });

  it('空库返回空集合 + settings undefined', async () => {
    const instance = makeDb();
    const loaded = await readWorkspace(instance);
    expect(loaded.snapshot.nodes).toEqual({});
    expect(loaded.snapshot.edges).toEqual([]);
    expect(loaded.snapshot.states).toEqual({});
    expect(loaded.snapshot.selfReports).toEqual([]);
    expect(loaded.viewStack).toEqual([]);
    expect(loaded.settings).toBeUndefined();
    expect(loaded.lastSavedAt).toBeUndefined();
    await instance.delete();
  });

  it('再次写入是全量替换，不残留旧节点', async () => {
    const instance = makeDb();
    await writeWorkspace(instance, snapshotWith(['A', 'B']), makeSettings(), []);
    await writeWorkspace(instance, snapshotWith(['C']), makeSettings(), []);
    const loaded = await readWorkspace(instance);
    expect(Object.keys(loaded.snapshot.nodes)).toHaveLength(1);
    expect(Object.values(loaded.snapshot.nodes)[0]?.label).toBe('C');
    await instance.delete();
  });

  it('clearWorkspace 清学习数据与视图栈，保留 settings 与 backups', async () => {
    const snapshot = snapshotWith(['梯度下降']);
    const nodeId = Object.keys(snapshot.nodes)[0]!;
    await writeWorkspace(globalDb, snapshot, makeSettings({ model: 'm-keep' }), viewStack);
    await globalDb.backups.put({
      id: 'backup-1',
      at: 1,
      bundle: {
        schemaVersion: 1,
        appVersion: '0.1.0',
        exportedAt: 1,
        checksum: '0'.repeat(64),
        nodes: [],
        edges: [],
        states: [],
        batches: [],
        quizSessions: [],
        selfReports: [],
        viewStack: [],
        settings: {
          provider: 'deepseek',
          baseUrl: DEFAULT_SETTINGS.baseUrl,
          model: 'm',
          mockMode: true,
          candidateCount: 5,
          quizMaxQuestions: 8,
          tokenBudget: 100000,
          theme: 'light',
          directionMaxDepth: 3,
          confidenceMode: 'elo',
          eloK: 32,
          eloKItem: 16,
        },
      },
    });

    await clearWorkspace();
    const loaded = await readWorkspace(globalDb);
    expect(loaded.snapshot.nodes).toEqual({});
    expect(loaded.snapshot.states).toEqual({});
    expect(loaded.viewStack).toEqual([]);
    // settings 是本机配置（含 apiKey），清空工作副本时不能一起清掉
    expect(loaded.settings?.model).toBe('m-keep');
    expect(await globalDb.backups.count()).toBe(1);
    void nodeId;
    await wipeGlobalDb();
  });
});

describe('autoSave', () => {
  it('debounce 触发自动保存（debounceMs=10，不真等 2 秒）', async () => {
    const instance = makeDb();
    const stop = startAutoSave({ db: instance, debounceMs: 10 });
    const node = createConceptNode({ label: '动量', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);

    await new Promise((resolve) => setTimeout(resolve, 120));
    const loaded = await readWorkspace(instance);
    expect(loaded.snapshot.nodes[node.id]?.label).toBe('动量');
    stop();
    await instance.delete();
  });

  it('flushWorkspaceNow 立即落盘（含 viewStore 的 scrollTop）', async () => {
    const instance = makeDb();
    const stop = startAutoSave({ db: instance, debounceMs: 10_000 });
    const node = createConceptNode({ label: '学习率', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);
    useViewStore.getState().hydrateStack([
      { viewId: 'v-flush', type: 'node-content', nodeId: node.id, scrollTop: 42, enteredAt: 1 },
    ]);

    await flushWorkspaceNow({ db: instance });
    stop();

    const loaded = await readWorkspace(instance);
    expect(loaded.snapshot.nodes[node.id]).toBeDefined();
    expect(loaded.viewStack[0]?.scrollTop).toBe(42);
    await instance.delete();
  });

  it('restoreWorkspace 恢复三个 store；空库时 restore=false 且不改动当前设置', async () => {
    const instance = makeDb();
    const node = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    const snapshot: CognitionSnapshot = {
      nodes: { [node.id]: node },
      edges: [],
      states: { [node.id]: createUserNodeState(node.id) },
      batches: {},
      quizSessions: {},
      selfReports: [],
    };
    await writeWorkspace(instance, snapshot, makeSettings({ model: 'from-db' }), viewStack);

    useSettingsStore.getState().update({ model: 'local-model' });
    const result = await restoreWorkspace({ db: instance });
    expect(result.restored).toBe(true);
    expect(result.viewStackLength).toBe(2);
    expect(useCognitionStore.getState().nodes[node.id]?.label).toBe('梯度下降');
    expect(useViewStore.getState().stack).toHaveLength(2);
    expect(useSettingsStore.getState().model).toBe('from-db');

    // 空库：不 hydrate、不改设置
    const empty = makeDb();
    useCognitionStore.getState().resetCognition();
    useSettingsStore.getState().update({ model: 'keep-me' });
    const emptyResult = await restoreWorkspace({ db: empty });
    expect(emptyResult.restored).toBe(false);
    expect(emptyResult.viewStackLength).toBe(0);
    expect(useCognitionStore.getState().nodes).toEqual({});
    expect(useSettingsStore.getState().model).toBe('keep-me');

    await instance.delete();
    await empty.delete();
  });
});

describe('applyOverwrite（覆盖导入）', () => {
  beforeEach(async () => {
    await wipeGlobalDb();
    useCognitionStore.getState().resetCognition();
    useViewStore.getState().resetStack();
    useSettingsStore.getState().reset();
  });

  function incomingBundle() {
    const node = createConceptNode({ label: '支持向量机', kind: 'keyword', granularity: 3 });
    const snapshot: CognitionSnapshot = {
      nodes: { [node.id]: node },
      edges: [],
      states: { [node.id]: createUserNodeState(node.id) },
      batches: {},
      quizSessions: {},
      selfReports: [],
    };
    return buildExportBundle(
      snapshot,
      [{ viewId: 'v-remote', type: 'node-content', nodeId: node.id, scrollTop: 5, enteredAt: 2 }],
    );
  }

  it('覆盖导入替换数据与视图栈，但不动本机设置（m10449）', async () => {
    useSettingsStore.getState().update({ apiKey: 'sk-local-secret', model: '本机模型', theme: 'dark' });
    const localNode = createConceptNode({ label: '本地概念', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(localNode);
    // 先把本机现场落库（应用真实的 write-through 路径）：设置不再由导入写入，
    // 所以「导入后 DB 里的设置仍是本机值」必须建立在「本机值本来就在库里」之上。
    await flushWorkspaceNow({ db: globalDb });

    const bundle = await incomingBundle();
    expect(Object.keys(bundle)).not.toContain('settings');
    await applyOverwrite(bundle);

    const incomingNode = bundle.nodes[0]!;
    expect(Object.keys(useCognitionStore.getState().nodes)).toEqual([incomingNode.id]);
    expect(useViewStore.getState().stack[0]?.viewId).toBe('v-remote');
    // 模型 / 主题 / 密钥三项都保持本机现状
    expect(useSettingsStore.getState().model).toBe('本机模型');
    expect(useSettingsStore.getState().theme).toBe('dark');
    expect(useSettingsStore.getState().apiKey).toBe('sk-local-secret');

    const loaded = await readWorkspace(globalDb);
    expect(loaded.snapshot.nodes[incomingNode.id]?.label).toBe('支持向量机');
    expect(loaded.viewStack[0]?.scrollTop).toBe(5);
    expect(loaded.settings?.apiKey).toBe('sk-local-secret');
    expect(loaded.settings?.model).toBe('本机模型');
  });

  it('旧文件带 settings 也照样忽略；只有 restoreSettings 才还原，apiKey 始终留本机', async () => {
    useSettingsStore.getState().update({ apiKey: 'sk-local-secret', model: '本机模型' });
    const legacy = { ...(await incomingBundle()), settings: toExportedSettings(makeSettings({ model: '文件里的模型' })) };

    await applyOverwrite(legacy);
    expect(useSettingsStore.getState().model).toBe('本机模型');

    await applyOverwrite(legacy, { restoreSettings: true });
    expect(useSettingsStore.getState().model).toBe('文件里的模型');
    expect(useSettingsStore.getState().apiKey).toBe('sk-local-secret');
  });

  it('覆盖前自动备份，只保留最近 3 份', async () => {
    useSettingsStore.getState().update({ apiKey: 'sk-local-secret' });
    const bundle = await incomingBundle();

    for (let round = 0; round < 4; round += 1) {
      const node = createConceptNode({ label: '第' + round + '轮本地', kind: 'keyword', granularity: 2 });
      useCognitionStore.getState().upsertNode(node);
      await applyOverwrite(bundle);
    }

    const backups = await globalDb.backups.orderBy('at').toArray();
    expect(backups).toHaveLength(BACKUP_RETAIN_COUNT);
    // at 单调递增，最早的两份已被淘汰
    expect(backups[0]!.at).toBeLessThan(backups[1]!.at);
    expect(backups[1]!.at).toBeLessThan(backups[2]!.at);
    // 备份记录的是覆盖前的内存状态（第 3 轮时 store 里是 bundle 的节点 + 上一轮导入结果）
    expect(backups[2]!.bundle.nodes.length).toBeGreaterThan(0);
  });

  it('第一次覆盖的备份包含覆盖前的本地数据', async () => {
    useSettingsStore.getState().update({ apiKey: 'sk-local-secret' });
    const localNode = createConceptNode({ label: '即将被覆盖', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(localNode);

    await applyOverwrite(await incomingBundle());

    const backups = await globalDb.backups.toArray();
    expect(backups).toHaveLength(1);
    expect(backups[0]!.bundle.nodes.some((node) => node.label === '即将被覆盖')).toBe(true);
  });

  it('自动保存启用时，待写快照不会在覆盖导入之后回写旧数据', async () => {
    const bundle = await incomingBundle();
    const incomingNode = bundle.nodes[0]!;
    const stop = startAutoSave({ db: globalDb });
    try {
      const localNode = createConceptNode({ label: '导入前本地节点', kind: 'keyword', granularity: 2 });
      useCognitionStore.getState().upsertNode(localNode);
      // 紧接着就导入，不给前面排队的自动保存先完成的机会。
      await applyOverwrite(bundle, { backup: false });
      await new Promise((resolve) => setTimeout(resolve, 30));
      const loaded = await readWorkspace(globalDb);
      expect(loaded.snapshot.nodes[localNode.id]).toBeUndefined();
      expect(loaded.snapshot.nodes[incomingNode.id]?.label).toBe('支持向量机');
    } finally {
      stop();
    }
  });

  it('backup=false 时不写备份', async () => {
    await applyOverwrite(await incomingBundle(), { backup: false });
    expect(await globalDb.backups.count()).toBe(0);
  });

  it('MINOR-15：listBackups 新→旧，restoreFromBackup 恢复旧数据且自身再备份', async () => {
    useSettingsStore.getState().update({ apiKey: 'sk-local-secret' });
    const localNode = createConceptNode({ label: '恢复目标', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(localNode);
    await applyOverwrite(await incomingBundle());
    const backups = await listBackups();
    expect(backups.length).toBeGreaterThan(0);
    expect(backups[0]!.bundle.nodes.some((n) => n.label === '恢复目标')).toBe(true);
    await restoreFromBackup(backups[0]!.id);
    expect(Object.values(useCognitionStore.getState().nodes).some((n) => n.label === '恢复目标')).toBe(true);
    expect(useSettingsStore.getState().apiKey).toBe('sk-local-secret');
    expect((await listBackups()).length).toBeGreaterThan(backups.length);
  });
});

describe('设置同步镜像（快速离页崩溃安全）', () => {
  const MIRROR_KEY = 'knowledge-nav.settings.mirror';
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    };
    useSettingsStore.getState().reset();
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).localStorage;
  });

  it('设置变更同步写镜像，且镜像不含 apiKey', async () => {
    const db = makeDb();
    const stop = startAutoSave({ db, debounceMs: 10_000 });
    useSettingsStore.getState().update({ theme: 'dark', apiKey: 'sk-mirror-secret' });
    stop();
    const raw = store.get(MIRROR_KEY);
    expect(raw).toBeTruthy();
    expect(raw!.includes('sk-mirror-secret')).toBe(false);
    const mirror = JSON.parse(raw!) as { savedAt: number; settings: { theme?: string } };
    expect(mirror.settings.theme).toBe('dark');
    expect(typeof mirror.savedAt).toBe('number');
  });

  it('镜像比库新 ⇒ 恢复时补回丢掉的那次设置变更', async () => {
    const db = makeDb();
    await writeWorkspace(db, snapshotWith(['甲']), makeSettings({ theme: 'light' }), []);
    const { lastSavedAt } = await readWorkspace(db);
    store.set(MIRROR_KEY, JSON.stringify({ savedAt: (lastSavedAt ?? 0) + 1000, settings: { theme: 'dark' } }));
    useSettingsStore.getState().update({ theme: 'light' });
    await restoreWorkspace({ db });
    expect(useSettingsStore.getState().theme).toBe('dark');
  });

  it('镜像不比库新 ⇒ 不覆盖库里的设置', async () => {
    const db = makeDb();
    await writeWorkspace(db, snapshotWith(['乙']), makeSettings({ theme: 'dark' }), []);
    const { lastSavedAt } = await readWorkspace(db);
    store.set(MIRROR_KEY, JSON.stringify({ savedAt: (lastSavedAt ?? 0) - 1000, settings: { theme: 'light' } }));
    await restoreWorkspace({ db });
    expect(useSettingsStore.getState().theme).toBe('dark');
  });

  it('坏镜像（非 JSON / schema 不合）被忽略，不影响恢复', async () => {
    const db = makeDb();
    await writeWorkspace(db, snapshotWith(['丙']), makeSettings({ theme: 'dark' }), []);
    store.set(MIRROR_KEY, '{not json');
    await restoreWorkspace({ db });
    expect(useSettingsStore.getState().theme).toBe('dark');
    store.set(MIRROR_KEY, JSON.stringify({ savedAt: Date.now() + 10_000, settings: { theme: 'neon' } }));
    await restoreWorkspace({ db });
    expect(useSettingsStore.getState().theme).toBe('dark');
  });
});

describe('cleanup', () => {
  it('测试数据库全部可关闭', async () => {
    for (const instance of createdDatabases) {
      await instance.delete();
    }
    expect(createdDatabases.length).toBeGreaterThan(0);
  });
});
