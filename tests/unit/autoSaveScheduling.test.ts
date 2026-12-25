import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeNavDb, clearWorkspaceIn, readWorkspace } from '@/services/persistence/db';
import { runExclusiveWorkspaceWrite, startAutoSave } from '@/services/persistence/autoSave';
import { useAssistantStore, setAssistantResponder } from '@/stores/assistantStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useViewStore } from '@/stores/viewStore';
import { createConceptNode } from '@/types/factories';

let dbSeq = 0;
const created: KnowledgeNavDb[] = [];
let stop: (() => void) | undefined;

function makeDb(): KnowledgeNavDb {
  dbSeq += 1;
  const instance = new KnowledgeNavDb('kn-autosave-schedule-test-' + dbSeq);
  created.push(instance);
  return instance;
}

function rwCalls(spy: { mock: { calls: unknown[][] } }): unknown[][] {
  return spy.mock.calls.filter((call) => call[0] === 'rw');
}

async function waitFor(probe: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await probe()) return;
    if (Date.now() >= deadline) throw new Error('等待自动保存超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  stop?.();
  stop = undefined;
  setAssistantResponder(null);
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useBookmarkStore.getState().clear();
  useAssistantStore.getState().clear();
  useSettingsStore.getState().reset();
});

afterEach(async () => {
  stop?.();
  stop = undefined;
  setAssistantResponder(null);
  vi.restoreAllMocks();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (const instance of created.splice(0)) await instance.delete().catch(() => undefined);
});

describe('自动保存调度（合并写 / 分表写）', () => {
  it('同一事件里的多次 store 更新只产生一次整库写事务', async () => {
    const db = makeDb();
    const spy = vi.spyOn(db, 'transaction');
    stop = startAutoSave({ db });
    spy.mockClear();

    const node = createConceptNode({ label: '合并写测试', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);
    useCognitionStore.getState().ensureState(node.id);
    useCognitionStore.getState().patchState(node.id, { exposure: 'seen' });

    await waitFor(async () => (await readWorkspace(db)).snapshot.states[node.id]?.exposure === 'seen');
    expect(rwCalls(spy)).toHaveLength(1);
    expect((await readWorkspace(db)).snapshot.nodes[node.id]?.label).toBe('合并写测试');
  });

  it('视图变化只写 viewStack 单表，不重写学习数据', async () => {
    const db = makeDb();
    const spy = vi.spyOn(db, 'transaction');
    stop = startAutoSave({ db });
    const node = createConceptNode({ label: '单表写测试', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);
    await waitFor(async () => (await readWorkspace(db)).snapshot.nodes[node.id] !== undefined);
    spy.mockClear();

    useViewStore.getState().hydrateStack([
      { viewId: 'v-scroll', type: 'node-content', nodeId: node.id, scrollTop: 42, enteredAt: 1 },
    ]);
    await waitFor(async () => (await readWorkspace(db)).viewStack[0]?.scrollTop === 42);

    const calls = rwCalls(spy);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toBe(db.viewStack);
    expect((await readWorkspace(db)).snapshot.nodes[node.id]?.label).toBe('单表写测试');
  });

  it('写库进行中继续发生的多次变更合并成下一份最新快照', async () => {
    const db = makeDb();
    let started = (): void => undefined;
    let release = (): void => undefined;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = db.transaction.bind(db);
    let firstWrite = true;
    const spy = vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      if (args[0] === 'rw' && firstWrite) {
        firstWrite = false;
        started();
        return gate.then(() => (original as (...inner: unknown[]) => unknown)(...args));
      }
      return (original as (...inner: unknown[]) => unknown)(...args);
    }) as unknown as typeof db.transaction);
    stop = startAutoSave({ db });

    const first = createConceptNode({ label: '第一次写', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(first);
    await startedPromise;
    const second = createConceptNode({ label: '写库中途新增', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(second);
    useCognitionStore.getState().patchState(first.id, { exposure: 'seen' });
    useCognitionStore.getState().patchState(first.id, { exposure: 'studied' });
    release();

    await waitFor(async () => {
      const loaded = await readWorkspace(db);
      return loaded.snapshot.nodes[second.id] !== undefined && loaded.snapshot.states[first.id]?.exposure === 'studied';
    });
    expect(rwCalls(spy)).toHaveLength(2);
  });

  it('排队的自动保存先落盘再执行排他清空，重置引发的通知不会把数据写回来', async () => {
    const db = makeDb();
    const spy = vi.spyOn(db, 'transaction');
    stop = startAutoSave({ db });
    const node = createConceptNode({ label: '清空前的待写数据', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);

    await runExclusiveWorkspaceWrite(async () => {
      await clearWorkspaceIn(db);
      useCognitionStore.getState().resetCognition();
      useViewStore.getState().resetStack();
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const loaded = await readWorkspace(db);
    expect(loaded.snapshot.nodes).toEqual({});
    expect(loaded.viewStack).toEqual([]);
    expect(rwCalls(spy)).toHaveLength(2);
  });
});
