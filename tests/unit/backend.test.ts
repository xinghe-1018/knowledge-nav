import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeBackend } from '@/services/backend';
import { KnowledgeNavDb, readWorkspace, writeWorkspace, type CognitionSnapshot } from '@/services/persistence/db';
import { flushWorkspaceNow, restoreWorkspace } from '@/services/persistence/autoSave';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { createConceptNode, createUserNodeState } from '@/types/factories';
import { createCandidateBatch } from '@/types/factories';
import type { ViewStackEntry } from '@/types';

let dbSeq = 0;
const createdDatabases: KnowledgeNavDb[] = [];

function makeDb(): KnowledgeNavDb {
  dbSeq += 1;
  const instance = new KnowledgeNavDb('kn-backend-test-' + dbSeq);
  createdDatabases.push(instance);
  return instance;
}

function emptySnapshot(): CognitionSnapshot {
  return { nodes: {}, edges: [], states: {}, batches: {}, quizSessions: {}, selfReports: [] };
}

const viewStack: ViewStackEntry[] = [
  { viewId: 'v1', type: 'node-content', nodeId: 'n-a', scrollTop: 42, enteredAt: 1000 },
];

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useSettingsStore.getState().reset();
});

describe('initializeBackend（OUTLINE §10 / §11）', () => {
  it('空库：不恢复数据，视图栈长度为 0', async () => {
    const handle = await initializeBackend({ db: makeDb(), watchNetwork: false });
    try {
      expect(handle.restored).toBe(false);
      expect(handle.viewStackLength).toBe(0);
    } finally {
      handle.dispose();
    }
  });

  it('有数据：恢复学习数据、视图栈与设置', async () => {
    const db = makeDb();
    const node = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    const snapshot = emptySnapshot();
    snapshot.nodes[node.id] = node;
    snapshot.states[node.id] = { ...createUserNodeState(node.id), exposure: 'studied' };
    await writeWorkspace(db, snapshot, { ...DEFAULT_SETTINGS, mockMode: false, candidateCount: 7 }, viewStack);

    const handle = await initializeBackend({ db, autoSave: false, watchNetwork: false });
    try {
      expect(handle.restored).toBe(true);
      expect(handle.viewStackLength).toBe(1);
      expect(useCognitionStore.getState().nodes[node.id]?.label).toBe('梯度下降');
      expect(useCognitionStore.getState().states[node.id]?.exposure).toBe('studied');
      expect(useViewStore.getState().stack).toHaveLength(1);
      expect(useViewStore.getState().stack[0]?.scrollTop).toBe(42);
      expect(useSettingsStore.getState().mockMode).toBe(false);
      expect(useSettingsStore.getState().candidateCount).toBe(7);
    } finally {
      handle.dispose();
    }
  });

  it('restore:false 且 autoSave:false：完全不碰库', async () => {
    const db = makeDb();
    const node = createConceptNode({ label: '只读', kind: 'keyword', granularity: 1 });
    const snapshot = emptySnapshot();
    snapshot.nodes[node.id] = node;
    await writeWorkspace(db, snapshot, DEFAULT_SETTINGS, []);

    const handle = await initializeBackend({ db, restore: false, autoSave: false, watchNetwork: false });
    try {
      expect(handle.restored).toBe(false);
      // 内存 store 没有被库覆盖（仍是空），库里的数据也没被清掉。
      expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(0);
      const workspace = await readWorkspace(db);
      expect(Object.keys(workspace.snapshot.nodes)).toHaveLength(1);
    } finally {
      handle.dispose();
    }
  });

  it('自动保存：store 变更后 flush 会写入工作副本', async () => {
    const db = makeDb();
    const handle = await initializeBackend({ db, debounceMs: 5, watchNetwork: false });
    try {
      const node = createConceptNode({ label: '学习率', kind: 'keyword', granularity: 2 });
      useCognitionStore.getState().upsertNode(node);
      await flushWorkspaceNow({ db });
      const workspace = await readWorkspace(db);
      expect(workspace.snapshot.nodes[node.id]?.label).toBe('学习率');
    } finally {
      handle.dispose();
    }
  });

  it('dispose 之后不再自动保存（可重复调用）', async () => {
    const db = makeDb();
    const handle = await initializeBackend({ db, debounceMs: 5, watchNetwork: false });
    handle.dispose();
    handle.dispose();

    useCognitionStore.getState().upsertNode(
      createConceptNode({ label: '不应落库', kind: 'keyword', granularity: 2 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    const workspace = await readWorkspace(db);
    expect(Object.keys(workspace.snapshot.nodes)).toHaveLength(0);
  });

  it('恢复失败时按空库继续（不抛错）', async () => {
    const broken = makeDb();
    const spy = vi.spyOn(broken, 'transaction').mockRejectedValue(new Error('IndexedDB 损坏'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handle = await initializeBackend({ db: broken, autoSave: false, watchNetwork: false });
    try {
      expect(handle.restored).toBe(false);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      handle.dispose();
      spy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('restoreWorkspace 可单独调用（与 initializeBackend 同口径）', async () => {
    const db = makeDb();
    const result = await restoreWorkspace({ db });
    expect(result).toEqual({ restored: false, viewStackLength: 0 });
    // 残留的 batch 引用也视为「有内容」，不会误判空库。
    const node = createConceptNode({ label: '集成学习', kind: 'keyword', granularity: 2 });
    const snapshot = emptySnapshot();
    snapshot.nodes[node.id] = node;
    snapshot.batches['b1'] = createCandidateBatch({ parentNodeId: node.id, items: [] });
    await writeWorkspace(db, snapshot, DEFAULT_SETTINGS, []);
    const again = await restoreWorkspace({ db });
    expect(again.restored).toBe(true);
  });
});
