/**
 * 助手历史持久化与导出/导入（M9，OUTLINE-NEXT §4.6）。
 *
 * 盯住四件事：
 * ① Dexie v4 新表能写能读能清，自动保存/启动恢复带上问答历史；
 * ② **流式中间态永不落库**（status=streaming 只在内存里）；
 * ③ assistant 是 optional 而不是 default([])，旧导出文件仍能导入（checksum 重算不会凭空多一个 []）；
 * ④ 导出绝不包含 assistantApiKey；合并导入按 id 去重、nodeId 重映射、悬空就丢。
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { setAssistantResponder, useAssistantStore } from '@/stores/assistantStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import { useViewStore } from '@/stores/viewStore';
import { createConceptNode } from '@/types/factories';
import type { AssistantMessageRecord } from '@/types/schemas';
import type { ExportBundle } from '@/types';

let dbSeq = 0;
const created: KnowledgeNavDb[] = [];
function makeDb(): KnowledgeNavDb {
  dbSeq += 1;
  const instance = new KnowledgeNavDb('kn-assistant-test-' + dbSeq);
  created.push(instance);
  return instance;
}

function emptySnapshot(): CognitionSnapshot {
  return { nodes: {}, edges: [], states: {}, batches: {}, quizSessions: [], selfReports: [] } as unknown as CognitionSnapshot;
}

function makeRecord(patch: Partial<AssistantMessageRecord> = {}): AssistantMessageRecord {
  return {
    id: 'assistant-' + Math.random().toString(36).slice(2, 10),
    role: 'assistant',
    text: '问答历史里的一条回答',
    at: 1000,
    ...patch,
  };
}

let stopAutoSave: (() => void) | undefined;

async function wipeGlobal(): Promise<void> {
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
      globalDb.bookmarks,
      globalDb.assistantMessages,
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
        globalDb.bookmarks.clear(),
        globalDb.assistantMessages.clear(),
        globalDb.settings.clear(),
        globalDb.meta.clear(),
        globalDb.backups.clear(),
      ]);
    },
  );
}

beforeEach(async () => {
  stopAutoSave?.();
  stopAutoSave = undefined;
  setAssistantResponder(null);
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
  useBookmarkStore.getState().clear();
  useAssistantStore.getState().clear();
  useSettingsStore.getState().reset();
  await wipeGlobal();
});

afterEach(async () => {
  stopAutoSave?.();
  stopAutoSave = undefined;
  setAssistantResponder(null);
  for (const instance of created.splice(0)) await instance.delete().catch(() => undefined);
});

describe('Dexie v4：assistantMessages 表', () => {
  it('写进去能读回来', async () => {
    const db = makeDb();
    const records = [makeRecord({ nodeId: 'node-a', route: '/node/node-a' }), makeRecord({ at: 2000, status: 'done' })];
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], records);
    const workspace = await readWorkspace(db);
    expect(workspace.assistantMessages).toEqual(records);
  });

  it('全量替换：第二次写入不带历史就清空（不留半写）', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], [makeRecord()]);
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], []);
    expect((await readWorkspace(db)).assistantMessages).toEqual([]);
  });

  it('clearWorkspace 清掉问答历史但保留 settings', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], [makeRecord()]);
    await clearWorkspaceIn(db);
    const workspace = await readWorkspace(db);
    expect(workspace.assistantMessages).toEqual([]);
    expect(workspace.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe('自动保存 / 启动恢复', () => {
  it('回答结束后无需手动 flush 也自动落库（两轮都 done）', async () => {
    const db = makeDb();
    setAssistantResponder(async () => ({ answer: '自动保存的回答', model: 'mock' }));
    stopAutoSave = startAutoSave({ db });
    await useAssistantStore.getState().ask('问题', { route: '/node/node-a' });
    await vi.waitFor(async () => {
      const workspace = await readWorkspace(db);
      expect(workspace.assistantMessages).toHaveLength(2);
      expect(workspace.assistantMessages.map((row) => row.role)).toEqual(['user', 'assistant']);
      expect(workspace.assistantMessages[1]?.status).toBe('done');
    });
  });

  it('回答出错后无需手动 flush 也把错误状态落库', async () => {
    const db = makeDb();
    setAssistantResponder(async () => {
      throw new Error('模拟失败');
    });
    stopAutoSave = startAutoSave({ db });
    await useAssistantStore.getState().ask('会失败的问题', { route: '/node/node-a' });
    await vi.waitFor(async () => {
      const workspace = await readWorkspace(db);
      expect(workspace.assistantMessages).toHaveLength(2);
      expect(workspace.assistantMessages[1]?.status).toBe('error');
      expect(workspace.assistantMessages[1]?.error).toContain('模拟失败');
    });
  });

  it('用户停止生成后无需手动 flush 也保存已有内容', async () => {
    const db = makeDb();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setAssistantResponder(async (input) => {
      input.onDelta('已经收到的内容');
      await gate;
      return { answer: '完整回答' };
    });
    stopAutoSave = startAutoSave({ db });
    const pending = useAssistantStore.getState().ask('中途停止', { route: '/node/node-a' });
    await vi.waitFor(() => expect(useAssistantStore.getState().messages[1]?.text).toBe('已经收到的内容'));
    useAssistantStore.getState().stop();
    release();
    await pending;
    await vi.waitFor(async () => {
      const workspace = await readWorkspace(db);
      expect(workspace.assistantMessages).toHaveLength(2);
      expect(workspace.assistantMessages[1]?.text).toBe('已经收到的内容');
      expect(workspace.assistantMessages[1]?.status).toBe('done');
    });
  });

  it('流式进行中不把 streaming 占位写进库', async () => {
    const db = makeDb();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setAssistantResponder(async (input) => {
      input.onDelta('半句');
      await gate;
      return { answer: '完整回答' };
    });
    stopAutoSave = startAutoSave({ db });
    const pending = useAssistantStore.getState().ask('流式中的问题', { route: '/node/node-a' });
    await Promise.resolve();
    await flushWorkspaceNow({ db });
    const midway = await readWorkspace(db);
    // 类型上记录只允许 done/error，这里断言「连字段值都不该出现」：用宽类型比较，避免 TS 判定无重叠。
    expect(midway.assistantMessages.some((row) => (row.status as string | undefined) === 'streaming')).toBe(false);
    expect(midway.assistantMessages).toHaveLength(1);
    expect(midway.assistantMessages[0]?.role).toBe('user');
    release();
    await pending;
    await flushWorkspaceNow({ db });
    expect((await readWorkspace(db)).assistantMessages).toHaveLength(2);
  });

  it('restoreWorkspace 把问答历史带回内存', async () => {
    const db = makeDb();
    const records = [makeRecord({ id: 'r1', at: 10, text: '早' }), makeRecord({ id: 'r2', at: 20, text: '晚', status: 'done' })];
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], records);
    const result = await restoreWorkspace({ db });
    expect(result.restored).toBe(true);
    const messages = useAssistantStore.getState().messages;
    expect(messages.map((message) => message.id)).toEqual(['r1', 'r2']);
    expect(useAssistantStore.getState().busy).toBe(false);
  });

  it('只有问答历史也算「有工作副本」，restored 为真', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], [makeRecord()]);
    const result = await restoreWorkspace({ db });
    expect(result.restored).toBe(true);
  });

  it('恢复时坏行丢掉，不让一条脏数据毁掉启动', async () => {
    const db = makeDb();
    await writeWorkspace(db, emptySnapshot(), DEFAULT_SETTINGS, [], [], [
      makeRecord({ id: 'ok' }),
      makeRecord({ id: '' }),
    ]);
    await restoreWorkspace({ db });
    expect(useAssistantStore.getState().messages.map((message) => message.id)).toEqual(['ok']);
  });
});

describe('导出', () => {
  it('缺省从 store 带 assistant 键（空历史时不写这个键）', async () => {
    const emptyBundle = await buildExportBundle(emptySnapshot(), [], {});
    expect('assistant' in emptyBundle).toBe(false);

    useAssistantStore.getState().hydrate([makeRecord({ id: 'a1', at: 10 }), makeRecord({ id: 'a2', at: 20 })]);
    const bundle = await buildExportBundle(emptySnapshot(), [], {});
    expect(bundle.assistant?.map((row) => row.id)).toEqual(['a1', 'a2']);
  });

  it('含 assistant 的导出文件能通过校验', async () => {
    const bundle = await buildExportBundle(emptySnapshot(), [], { assistant: [makeRecord({ at: 10 })] });
    const parsed = JSON.parse(JSON.stringify(bundle)) as unknown;
    const verified = await verifyExportBundle(parsed);
    expect(verified.ok).toBe(true);
  });

  it('导出文件绝不包含 assistantApiKey（也不含任何设置）', async () => {
    useSettingsStore.getState().update({ assistantApiKey: 'sk-assistant-secret-xyz' });
    useAssistantStore.getState().hydrate([makeRecord()]);
    const bundle = await buildExportBundle(emptySnapshot(), [], {});
    const text = JSON.stringify(bundle);
    expect(text).not.toContain('sk-assistant-secret-xyz');
    expect(text).not.toContain('"assistantApiKey"');
    expect(text).not.toContain('"settings"');
  });

  it('流式占位不会混进导出文件', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setAssistantResponder(async (input) => {
      input.onDelta('半句');
      await gate;
      return { answer: '回答' };
    });
    const pending = useAssistantStore.getState().ask('问题', { route: '/tree' });
    await Promise.resolve();
    const bundle = await buildExportBundle(emptySnapshot(), [], {});
    expect(bundle.assistant?.some((row) => (row.status as string | undefined) === 'streaming')).toBe(false);
    release();
    await pending;
  });
});

describe('覆盖导入 / 备份恢复', () => {
  it('覆盖导入带上文件里的问答历史（DB 与内存都替换）', async () => {
    const bundle = await buildExportBundle(emptySnapshot(), [], {
      assistant: [makeRecord({ id: 'remote-1', text: '文件里的回答', at: 10 })],
    });
    await applyOverwrite(bundle);
    expect(useAssistantStore.getState().messages.map((message) => message.id)).toEqual(['remote-1']);
    const workspace = await readWorkspace(globalDb);
    expect(workspace.assistantMessages.map((row) => row.id)).toEqual(['remote-1']);
  });

  it('文件里没有 assistant 键时清空本地历史（整库替换口径）', async () => {
    useAssistantStore.getState().hydrate([makeRecord({ id: 'local-1' })]);
    const bundle = await buildExportBundle(emptySnapshot(), [], { assistant: [] });
    expect('assistant' in bundle).toBe(false);
    await applyOverwrite(bundle);
    expect(useAssistantStore.getState().messages).toHaveLength(0);
  });

  it('覆盖前备份带着当时的问答历史，恢复能带回来', async () => {
    useAssistantStore.getState().hydrate([makeRecord({ id: 'local-1', text: '本机历史' })]);
    const incoming = await buildExportBundle(emptySnapshot(), [], { assistant: [makeRecord({ id: 'remote-1' })] });
    await applyOverwrite(incoming, { backup: true });
    expect(useAssistantStore.getState().messages.map((message) => message.id)).toEqual(['remote-1']);
    const backups = await listBackups();
    expect(backups).toHaveLength(1);
    await restoreFromBackup(backups[0]?.id as string);
    expect(useAssistantStore.getState().messages.map((message) => message.id)).toEqual(['local-1']);
  });
});

describe('合并导入', () => {
  it('按 id 去重、统计新增、nodeId 重映射', async () => {
    const localNode = createConceptNode({ label: '线性回归', kind: 'keyword', granularity: 1 });
    const localSnapshot = emptySnapshot();
    localSnapshot.nodes[localNode.id] = localNode;
    const incomingNode = createConceptNode({ label: '线性回归', kind: 'keyword', granularity: 1 });
    const incomingSnapshot = emptySnapshot();
    incomingSnapshot.nodes[incomingNode.id] = incomingNode;

    const incomingBundle = await buildExportBundle(incomingSnapshot, [], {
      assistant: [
        makeRecord({ id: 'dup', at: 10, nodeId: incomingNode.id }),
        makeRecord({ id: 'fresh', at: 20, nodeId: incomingNode.id }),
      ],
    });
    const localRecord = makeRecord({ id: 'dup', at: 5, text: '本机那条' });
    const result = planMerge(
      { snapshot: localSnapshot, viewStack: [], bookmarks: [], assistant: [localRecord] },
      incomingBundle as ExportBundle,
    );
    const ids = result.merged.assistant.map((row) => row.id);
    expect(ids).toEqual(['dup', 'fresh']);
    expect(result.merged.assistant[0]?.text).toBe('本机那条');
    expect(result.summary.addedAssistant).toBe(1);
    // 导入节点的 id 被重映射到本机同概念节点
    expect(result.merged.assistant[1]?.nodeId).toBe(localNode.id);
  });

  it('incoming 的 nodeId 在合并结果里悬空时删掉（不留死链）', async () => {
    const incomingBundle = await buildExportBundle(emptySnapshot(), [], {
      assistant: [makeRecord({ id: 'orphan', at: 10, nodeId: 'node-not-present' })],
    });
    const merged = planMerge(
      { snapshot: emptySnapshot(), viewStack: [], bookmarks: [], assistant: [] },
      incomingBundle,
    );
    expect(merged.merged.assistant[0]?.id).toBe('orphan');
    expect(merged.merged.assistant[0]?.nodeId).toBeUndefined();
  });
});
