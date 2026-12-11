/**
 * 书签的持久化与导出/导入（m09891）。
 *
 * 重点盯三件事：
 * ① Dexie v3 新表能写能读能清，自动保存/启动恢复带上书签；
 * ② **旧导出文件仍然能导入**：bookmarks 是 optional 而不是 default([])，
 *    否则 zod 解析后凭空多出一个 []，checksum 重算必然对不上（见 zExportBundle 注释）；
 * ③ 合并导入按 canonicalKey 去重、重映射节点引用、丢掉远端 originViewId（本地栈里没有那个 viewId）。
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  KnowledgeNavDb,
  clearWorkspaceIn,
  db as globalDb,
  readWorkspace,
  writeWorkspace,
  type CognitionSnapshot,
} from '@/services/persistence/db';
import { flushWorkspaceNow, restoreWorkspace, startAutoSave } from '@/services/persistence/autoSave';
import { buildExportBundle, verifyExportBundle } from '@/services/persistence/exportImport';
import { applyOverwrite, listBackups, planMerge, restoreFromBackup } from '@/services/persistence/mergeEngine';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useViewStore } from '@/stores/viewStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import { createConceptNode } from '@/types/factories';
import { zExportBundle } from '@/types/schemas';
import type { Bookmark, ExportBundle } from '@/types';

let dbSeq = 0;
const created: KnowledgeNavDb[] = [];
function makeDb(): KnowledgeNavDb {
  dbSeq += 1;
  const instance = new KnowledgeNavDb('kn-bookmark-test-' + dbSeq);
  created.push(instance);
  return instance;
}

function emptySnapshot(): CognitionSnapshot {
  return { nodes: {}, edges: [], states: {}, batches: {}, quizSessions: [], selfReports: [] } as unknown as CognitionSnapshot;
}

function snapshotWithNode(label: string): { snapshot: CognitionSnapshot; nodeId: string } {
  const snapshot = emptySnapshot();
  const node = createConceptNode({ label, kind: 'keyword', granularity: 1 });
  snapshot.nodes[node.id] = node;
  return { snapshot, nodeId: node.id };
}

function makeBookmark(patch: Partial<Bookmark> = {}): Bookmark {
  return {
    id: 'bookmark-' + Math.random().toString(36).slice(2, 8),
    canonicalKey: '线性回归',
    label: '线性回归',
    source: 'candidate',
    createdAt: 1000,
    status: 'pending',
    ...patch,
  };
}

async function wipeGlobal(): Promise<void> {
  await globalDb.transaction(
    'rw',
    [globalDb.nodes, globalDb.edges, globalDb.states, globalDb.batches, globalDb.quizSessions,
      globalDb.selfReports, globalDb.viewStack, globalDb.bookmarks, globalDb.settings, globalDb.meta, globalDb.backups],
    async () => {
      await Promise.all([
        globalDb.nodes.clear(), globalDb.edges.clear(), globalDb.states.clear(), globalDb.batches.clear(),
        globalDb.quizSessions.clear(), globalDb.selfReports.clear(), globalDb.viewStack.clear(),
        globalDb.bookmarks.clear(), globalDb.settings.clear(), globalDb.meta.clear(), globalDb.backups.clear(),
      ]);
    },
  );
}

let stopAutoSave: (() => void) | undefined;

beforeEach(async () => {
  stopAutoSave?.();
  stopAutoSave = undefined;
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useBookmarkStore.getState().clear();
  useSettingsStore.getState().reset();
  await wipeGlobal();
});

afterEach(async () => {
  stopAutoSave?.();
  stopAutoSave = undefined;
  for (const instance of created.splice(0)) await instance.delete().catch(() => {});
});

describe('Dexie v3：书签表', () => {
  it('写进去能读回来，形状与内存对象一致', async () => {
    const db = makeDb();
    const bookmark = makeBookmark({ originNodeId: 'node-a', originViewId: 'view-a', originBatchId: 'batch-a', reason: '最基础的监督模型', difficulty: 2 });
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [bookmark]);
    const workspace = await readWorkspace(db);
    expect(workspace.bookmarks).toEqual([bookmark]);
  });

  it('全量替换：第二次写入不带书签就把表清空（不留半写状态）', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [makeBookmark()]);
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, []);
    expect((await readWorkspace(db)).bookmarks).toEqual([]);
  });

  it('clearWorkspace 清掉书签，但保留 settings（与其余学习数据同口径）', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [makeBookmark()]);
    await clearWorkspaceIn(db);
    const workspace = await readWorkspace(db);
    expect(workspace.bookmarks).toEqual([]);
    expect(workspace.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('空库读出空清单（旧库没有这张表也不炸）', async () => {
    const db = makeDb();
    expect((await readWorkspace(db)).bookmarks).toEqual([]);
  });
});

describe('自动保存 / 启动恢复', () => {
  it('收藏后 flush，再恢复能把书签带回来', async () => {
    const db = makeDb();
    stopAutoSave = startAutoSave({ db });
    useBookmarkStore.getState().add({ canonicalKey: '过拟合', label: '过拟合', source: 'candidate', originNodeId: 'node-a' }, 1000);
    await flushWorkspaceNow({ db });
    useBookmarkStore.getState().clear();
    const result = await restoreWorkspace({ db });
    expect(result.restored).toBe(true);
    const list = useBookmarkStore.getState().bookmarks;
    expect(list).toHaveLength(1);
    expect(list[0]!.canonicalKey).toBe('过拟合');
    expect(list[0]!.originNodeId).toBe('node-a');
  });

  it('只有书签、没有节点时也算「恢复过数据」（否则清单会被丢掉）', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [makeBookmark()]);
    useBookmarkStore.getState().clear();
    const result = await restoreWorkspace({ db });
    expect(result.restored).toBe(true);
    expect(useBookmarkStore.getState().bookmarks).toHaveLength(1);
  });

  it('坏行被丢掉，不拖垮整个启动恢复', async () => {
    const db = makeDb();
    await db.bookmarks.bulkPut([
      makeBookmark(),
      { id: 'broken', label: '缺 canonicalKey' } as unknown as Bookmark,
    ]);
    await restoreWorkspace({ db });
    const list = useBookmarkStore.getState().bookmarks;
    expect(list).toHaveLength(1);
    expect(list[0]!.canonicalKey).toBe('线性回归');
  });
});

describe('导出 / 校验和 / 旧文件兼容', () => {
  it('导出带书签，校验通过；篡改书签内容则校验失败', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const bundle = await buildExportBundle(snapshot, [], { bookmarks: [makeBookmark()] });
    expect(bundle.bookmarks).toHaveLength(1);
    expect((await verifyExportBundle(bundle)).ok).toBe(true);
    const tampered = { ...bundle, bookmarks: [{ ...bundle.bookmarks![0]!, label: '被改过' }] };
    const result = await verifyExportBundle(tampered);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('checksum');
  });

  it('空清单不写 bookmarks 键（旧文件与新文件双向兼容）', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const bundle = await buildExportBundle(snapshot, [], { bookmarks: [] });
    expect('bookmarks' in bundle).toBe(false);
    const parsed = zExportBundle.parse(bundle);
    expect(parsed.bookmarks).toBeUndefined();
    expect((await verifyExportBundle(bundle)).ok).toBe(true);
  });

  it('旧导出文件（完全没有 bookmarks 字段）仍然校验通过', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const old = await buildExportBundle(snapshot, []);
    const roundTrip = JSON.parse(JSON.stringify(old)) as unknown;
    const result = await verifyExportBundle(roundTrip);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.bookmarks).toBeUndefined();
  });

  it('删掉新文件里的 bookmarks 键会被校验和拦下（说明它确实进了 checksum）', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const bundle = await buildExportBundle(snapshot, [], { bookmarks: [makeBookmark()] });
    const stripped: Record<string, unknown> = { ...bundle };
    delete stripped.bookmarks;
    const result = await verifyExportBundle(stripped);
    expect(result.ok).toBe(false);
  });
});

describe('合并导入', () => {
  function incomingBundle(bookmarks: Bookmark[], snapshot: CognitionSnapshot): Promise<ExportBundle> {
    return buildExportBundle(snapshot, [], { bookmarks });
  }

  it('按 canonicalKey 去重：本地已有的不重复追加', async () => {
    const { snapshot, nodeId } = snapshotWithNode('机器学习');
    const local = makeBookmark({ canonicalKey: '线性回归', originNodeId: nodeId });
    const incoming = await incomingBundle([makeBookmark({ canonicalKey: '线性回归' }), makeBookmark({ canonicalKey: '过拟合', label: '过拟合' })], snapshot);
    const result = planMerge({ snapshot, viewStack: [], bookmarks: [local] }, incoming);
    expect(result.summary.addedBookmarks).toBe(1);
    expect(result.merged.bookmarks).toHaveLength(2);
    expect(result.merged.bookmarks[0]!.id).toBe(local.id);
  });

  it('节点 id 撞车时重映射书签里的 nodeId / originNodeId，并丢掉远端 originViewId', async () => {
    const local = snapshotWithNode('机器学习');
    const remote = snapshotWithNode('机器学习');
    // 远端另有一个概念，id 与本地那个不同但 canonicalKey 相同 → 合并到本地 id
    const remoteBookmark = makeBookmark({
      canonicalKey: '过拟合',
      label: '过拟合',
      nodeId: remote.nodeId,
      originNodeId: remote.nodeId,
      originViewId: 'view-远端',
    });
    const incoming = await incomingBundle([remoteBookmark], remote.snapshot);
    const result = planMerge({ snapshot: local.snapshot, viewStack: [], bookmarks: [] }, incoming);
    expect(result.summary.addedBookmarks).toBe(1);
    const merged = result.merged.bookmarks[0]!;
    expect(merged.originViewId).toBeUndefined();
    expect(merged.nodeId).toBe(local.nodeId);
    expect(merged.originNodeId).toBe(local.nodeId);
  });

  it('悬空引用被剥掉：来源节点不在合并结果里就不留 originNodeId', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const incoming = await incomingBundle([makeBookmark({ originNodeId: 'node-不存在', nodeId: 'node-也不存在', originBatchId: 'batch-不存在' })], snapshot);
    const result = planMerge({ snapshot, viewStack: [], bookmarks: [] }, incoming);
    const merged = result.merged.bookmarks[0]!;
    expect(merged.originNodeId).toBeUndefined();
    expect(merged.nodeId).toBeUndefined();
    expect(merged.originBatchId).toBeUndefined();
  });

  it('旧文件（无 bookmarks）合并时不报错，本机清单原样保留', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    const local = makeBookmark();
    const incoming = await buildExportBundle(snapshot, []);
    const result = planMerge({ snapshot, viewStack: [], bookmarks: [local] }, incoming);
    expect(result.summary.addedBookmarks).toBe(0);
    expect(result.merged.bookmarks).toEqual([local]);
  });
});

describe('覆盖导入 / 备份后悔药', () => {
  it('覆盖导入按文件替换书签，并同步内存 store', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    useBookmarkStore.getState().add({ canonicalKey: '本地想学', label: '本地想学', source: 'keyword' }, 500);
    const incoming = await buildExportBundle(snapshot, [], { bookmarks: [makeBookmark({ canonicalKey: '文件里的', label: '文件里的' })] });
    await applyOverwrite(incoming);
    expect(useBookmarkStore.getState().bookmarks.map((item) => item.canonicalKey)).toEqual(['文件里的']);
    expect((await readWorkspace(globalDb)).bookmarks.map((item) => item.canonicalKey)).toEqual(['文件里的']);
  });

  it('覆盖导入后能从备份恢复回原来的书签', async () => {
    const { snapshot } = snapshotWithNode('机器学习');
    useBookmarkStore.getState().add({ canonicalKey: '覆盖前', label: '覆盖前', source: 'keyword' }, 500);
    await flushWorkspaceNow({ db: globalDb });
    const incoming = await buildExportBundle(snapshot, [], { bookmarks: [makeBookmark({ canonicalKey: '覆盖后', label: '覆盖后' })] });
    await applyOverwrite(incoming);
    const backups = await listBackups();
    expect(backups.length).toBeGreaterThan(0);
    await restoreFromBackup(backups[0]!.id);
    expect(useBookmarkStore.getState().bookmarks.map((item) => item.canonicalKey)).toContain('覆盖前');
  });
});
