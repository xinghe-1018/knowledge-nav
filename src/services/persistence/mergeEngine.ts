/**
 * 合并导入 / 覆盖导入（OUTLINE §6.5 / §6.6，M4）。
 *
 * 两条路径刻意分开：
 * - planMerge：**纯函数**，给 UI 出合并预览（加了多少节点、哪些状态冲突），不碰 store/DB；
 * - applyOverwrite：覆盖导入，先备份最近 3 份再整库替换，失败由 Dexie 事务回滚。
 *
 * 合并口径（§6.6 保守合并）：
 * - 节点按 canonicalKey 匹配（同名不同 id 视为同一概念），并入 aliases / parentIds，保留本地 content；
 * - 边去重并集；states 用 cognitionStore 已有的 mergeUserNodeStates（证据优先级 + lastVisitedAt 取更强）；
 * - batches / quizSessions 按 id 去重追加；selfReports 无 id，用内容指纹去重；
 * - settings 既不合并也不覆盖（m10449：导出文件不含设置，导入不改本机配置）；viewStack 用本地现场。
 */
import {
  EVIDENCE_PRIORITY,
  cognitionSnapshot,
  mergeUserNodeStates,
  useCognitionStore,
} from '@/stores/cognitionStore';
import { getSettings, useSettingsStore } from '@/stores/settingsStore';
import { ASSISTANT_HISTORY_LIMIT, toAssistantRecords, useAssistantStore } from '@/stores/assistantStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useViewStore } from '@/stores/viewStore';
import { newId } from '@/lib/id';
import { APP_VERSION } from '@/lib/constants';
import { toExportedSettings } from '@/types/factories';
import { zSettings } from '@/types/schemas';
import type {
  Bookmark,
  CandidateBatch,
  ConceptNode,
  Edge,
  ExportBundle,
  QuizSession,
  SelfReport,
  Settings,
  UserNodeState,
  ViewStackEntry,
} from '@/types';
import {
  BACKUP_RETAIN_COUNT,
  LAST_SAVED_AT_KEY,
  SETTINGS_KEY,
  db as defaultDb,
  type BackupRow,
  type CognitionSnapshot,
} from './db';
import type { AssistantMessageRecord } from '@/types/schemas';
import { stableStringify } from './exportImport';
import { runExclusiveWorkspaceWrite } from './autoSave';

export interface MergeSummary {
  addedNodes: number;
  mergedNodes: number;
  addedEdges: number;
  addedSessions: number;
  addedReports: number;
  addedBatches: number;
  /** 想学书签（m09891）：按 canonicalKey 去重后新增的条数。 */
  addedBookmarks: number;
  /** 随身问答历史（M9）：按消息 id 去重后新增的条数。 */
  addedAssistant: number;
}

export interface MergeConflict {
  nodeId: string;
  field: 'mastery' | 'confidence';
  local: string | number;
  incoming: string | number;
  resolved: string | number;
}

export interface PlanMergeResult {
  merged: {
    snapshot: CognitionSnapshot;
    viewStack: ViewStackEntry[];
    bookmarks: Bookmark[];
    assistant: AssistantMessageRecord[];
  };
  summary: MergeSummary;
  conflicts: MergeConflict[];
}

export interface MergeLocalState {
  snapshot: CognitionSnapshot;
  viewStack: ViewStackEntry[];
  /** 本机想学书签；缺省按空清单处理（旧调用方/测试不必改）。 */
  bookmarks?: Bookmark[];
  /** 本机问答历史（M9）；缺省从 assistantStore 现读（旧调用方/测试不必改）。 */
  assistant?: AssistantMessageRecord[];
}

function edgeKeyOf(edge: Edge): string {
  return edge.from + '|' + edge.to + '|' + edge.type;
}

function uniq<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/** 合并节点字段：本地 id / 正文 / 标签优先，其余取并集或补空（§6.6 保守）。 */
function mergeNodeFields(local: ConceptNode, incoming: ConceptNode, parentIds: string[]): ConceptNode {
  const userFlag =
    local.userFlag === undefined && incoming.userFlag === undefined
      ? undefined
      : {
          ...local.userFlag,
          ...incoming.userFlag,
          ...(local.userFlag?.corrected === true || incoming.userFlag?.corrected === true
            ? { corrected: true }
            : {}),
          ...(local.userFlag?.disputed === true || incoming.userFlag?.disputed === true
            ? { disputed: true }
            : {}),
        };
  return {
    ...local,
    aliases: uniq([...local.aliases, ...incoming.aliases]),
    parentIds,
    // 本地已生成的正文优先，不因导入而覆盖（本地可能已带 corrections）。
    content: local.content ?? incoming.content,
    summary: local.summary ?? incoming.summary,
    ...(userFlag === undefined ? {} : { userFlag }),
  };
}

/**
 * 计算合并结果（纯函数，可直接单测）。incoming 的节点 id 会按 canonicalKey 映射到本地 id，
 * 并把 edges/states/batches/sessions/boundary 里的引用一起重映射，避免导入后出现悬空引用。
 */
export function planMerge(
  local: MergeLocalState,
  incoming: ExportBundle,
  resolutions?: Record<string, 'local' | 'incoming'>,
): PlanMergeResult {
  const nodes: Record<string, ConceptNode> = { ...local.snapshot.nodes };
  const states: Record<string, UserNodeState> = { ...local.snapshot.states };
  const batches: Record<string, CandidateBatch> = { ...local.snapshot.batches };
  const quizSessions: Record<string, QuizSession> = { ...local.snapshot.quizSessions };
  const selfReports: SelfReport[] = [...local.snapshot.selfReports];
  const edges: Edge[] = [...local.snapshot.edges];

  const summary: MergeSummary = {
    addedNodes: 0,
    mergedNodes: 0,
    addedEdges: 0,
    addedSessions: 0,
    addedReports: 0,
    addedBatches: 0,
    addedBookmarks: 0,
    addedAssistant: 0,
  };
  const conflicts: MergeConflict[] = [];

  const idByCanonicalKey = new Map<string, string>();
  for (const node of Object.values(nodes)) idByCanonicalKey.set(node.canonicalKey, node.id);

  /** incoming 节点 id → 合并后的本地 id；未命中且不冲突时保持原 id。 */
  const idMap = new Map<string, string>();
  for (const node of incoming.nodes) {
    const matchedId = idByCanonicalKey.get(node.canonicalKey);
    if (matchedId !== undefined) {
      idMap.set(node.id, matchedId);
    } else if (nodes[node.id] === undefined) {
      idMap.set(node.id, node.id);
    } else {
      // 导入文件的 id 与本地另一个概念撞了：换新 id（canonicalKey 不同 = 不同概念）。
      idMap.set(node.id, newId('node'));
    }
  }
  const remap = (id: string): string => idMap.get(id) ?? id;

  // 第一轮：节点本体（先建映射，parentIds 才能重映射）。
  for (const node of incoming.nodes) {
    const targetId = remap(node.id);
    const incomingParents = uniq(node.parentIds.map(remap)).filter((id) => id !== targetId);
    const existing = nodes[targetId];
    if (existing !== undefined && existing.canonicalKey === node.canonicalKey) {
      // 合并保留本地多路径父链：本地 ∪ 导入（审计 MAJOR-7，原来只用导入会丢本地父链）
      const parentIds = uniq([...existing.parentIds, ...incomingParents]).filter((id) => id !== targetId);
      nodes[targetId] = mergeNodeFields(existing, node, parentIds);
      summary.mergedNodes += 1;
    } else {
      const created: ConceptNode = { ...node, id: targetId, aliases: uniq(node.aliases), parentIds: incomingParents };
      nodes[targetId] = created;
      summary.addedNodes += 1;
    }
  }

  // 第二轮：状态（引用新节点的状态必须一起映射，否则 mergeUserNodeStates 的 nodeId 会指向不存在的概念）。
  for (const state of incoming.states) {
    const targetId = remap(state.nodeId);
    if (nodes[targetId] === undefined) continue;
    const mapped: UserNodeState = { ...state, nodeId: targetId };
    const current = states[targetId];
    if (current === undefined) {
      states[targetId] = mapped;
      continue;
    }
    const merged = mergeUserNodeStates(current, mapped);
    // 同级证据、同一时刻、结论不同 → 记冲突（默认取导入值，UI 可让用户改）。
    // mergeUserNodeStates 在完全平手时保留 target（本地），所以这里显式按「导入文件较新」裁决。
    const samePriority =
      priorityOfEvidence(current) === priorityOfEvidence(mapped) && current.lastVisitedAt === mapped.lastVisitedAt;
    const resolvedState: UserNodeState = { ...merged };
    if (samePriority) {
      if (current.mastery !== mapped.mastery) {
        const choice = resolutions?.[targetId + '|mastery'] ?? 'incoming';
        const value = choice === 'local' ? current.mastery : mapped.mastery;
        resolvedState.mastery = value;
        conflicts.push({ nodeId: targetId, field: 'mastery', local: current.mastery, incoming: mapped.mastery, resolved: value });
      }
      if (current.confidence !== mapped.confidence) {
        const choice = resolutions?.[targetId + '|confidence'] ?? 'incoming';
        const value = choice === 'local' ? current.confidence : mapped.confidence;
        resolvedState.confidence = value;
        // θ 与置信度同源：选哪一侧的 confidence 就用哪一侧的 θ，避免校准量与档位脱节（审计 MINOR-10）
        resolvedState.theta = choice === 'local' ? current.theta : mapped.theta;
        conflicts.push({ nodeId: targetId, field: 'confidence', local: current.confidence, incoming: mapped.confidence, resolved: value });
      }
    }
    states[targetId] = resolvedState;
  }

  // 第三轮：边（去重并集；两端都必须有节点，避免悬空边）。
  const edgeKeys = new Set(edges.map(edgeKeyOf));
  for (const edge of incoming.edges) {
    const mapped: Edge = { from: remap(edge.from), to: remap(edge.to), type: edge.type };
    if (nodes[mapped.from] === undefined || nodes[mapped.to] === undefined) continue;
    const key = edgeKeyOf(mapped);
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push(mapped);
    summary.addedEdges += 1;
  }

  // 第四轮：批次 / 测验会话（按 id 去重追加，引用重映射）。
  for (const batch of incoming.batches) {
    if (batches[batch.id] !== undefined) continue;
    const parentNodeId = remap(batch.parentNodeId);
    if (nodes[parentNodeId] === undefined) continue;
    batches[batch.id] = {
      ...batch,
      parentNodeId,
      items: batch.items.map((item) =>
        item.nodeId === undefined ? item : { ...item, nodeId: remap(item.nodeId) },
      ),
    };
    summary.addedBatches += 1;
  }

  for (const session of incoming.quizSessions) {
    if (quizSessions[session.id] !== undefined) continue;
    const directionNodeId = remap(session.directionNodeId);
    if (nodes[directionNodeId] === undefined) continue;
    const boundary =
      session.boundary === undefined
        ? undefined
        : {
            ...session.boundary,
            suggestedEntryNodeIds: session.boundary.suggestedEntryNodeIds
              .map(remap)
              .filter((id) => nodes[id] !== undefined),
          };
    quizSessions[session.id] = { ...session, directionNodeId, ...(boundary === undefined ? {} : { boundary }) };
    summary.addedSessions += 1;
  }

  // 第五轮：自述（schema 无 id，用内容指纹去重；同一段自述重复导入不叠加）。
  const reportKeys = new Set(selfReports.map((report) => stableStringify(report)));
  for (const report of incoming.selfReports) {
    const key = stableStringify(report);
    if (reportKeys.has(key)) continue;
    reportKeys.add(key);
    selfReports.push(report);
    summary.addedReports += 1;
  }

  // 第六轮：想学书签（m09891）。按 canonicalKey 去重（同一概念从不同页收藏只留一条）；
  // 本地已有的保守保留（与 content 同口径：本地的收藏位置/状态更贴近用户现状）。
  // originViewId 一律丢掉——视图栈用本地现场，远端的 viewId 在本地栈里不存在，留着只会让
  // 「回到收藏处」走一次必然失败的查找；originNodeId / originBatchId 重映射后仍然可用。
  const bookmarks: Bookmark[] = [...(local.bookmarks ?? [])];
  const bookmarkKeys = new Set(bookmarks.map((item) => item.canonicalKey));
  for (const bookmark of incoming.bookmarks ?? []) {
    if (bookmarkKeys.has(bookmark.canonicalKey)) continue;
    const originNodeId = bookmark.originNodeId === undefined ? undefined : remap(bookmark.originNodeId);
    const originBatch = bookmark.originBatchId === undefined ? undefined : batches[bookmark.originBatchId];
    const originBatchId = originBatch !== undefined && originBatch.parentNodeId === originNodeId
      ? originBatch.id
      : undefined;
    const nodeId = bookmark.nodeId === undefined ? undefined : remap(bookmark.nodeId);
    const mapped: Bookmark = {
      ...bookmark,
      ...(nodeId !== undefined && nodes[nodeId] !== undefined ? { nodeId } : {}),
      ...(originNodeId !== undefined && nodes[originNodeId] !== undefined ? { originNodeId } : {}),
      ...(originBatchId === undefined ? {} : { originBatchId }),
    };
    delete mapped.originViewId;
    if (originBatchId === undefined) delete mapped.originBatchId;
    if (mapped.nodeId !== undefined && nodes[mapped.nodeId] === undefined) delete mapped.nodeId;
    if (mapped.originNodeId !== undefined && nodes[mapped.originNodeId] === undefined) delete mapped.originNodeId;
    bookmarkKeys.add(mapped.canonicalKey);
    bookmarks.push(mapped);
    summary.addedBookmarks += 1;
  }

  // 第七轮：随身问答历史（M9）。按消息 id 去重（同一份导出重复导入不叠加）；
  // nodeId 跟着节点重映射，悬空就丢掉 —— 助手窗里的「这条回答属于哪一页」指到不存在的节点只会死链。
  const localAssistant = local.assistant ?? toAssistantRecords(useAssistantStore.getState().messages);
  const assistant: AssistantMessageRecord[] = [...localAssistant];
  const assistantIds = new Set(assistant.map((message) => message.id));
  for (const message of incoming.assistant ?? []) {
    if (assistantIds.has(message.id)) continue;
    const mappedNodeId = message.nodeId === undefined ? undefined : remap(message.nodeId);
    const next: AssistantMessageRecord = {
      ...message,
      ...(mappedNodeId !== undefined && nodes[mappedNodeId] !== undefined ? { nodeId: mappedNodeId } : {}),
    };
    if (next.nodeId !== undefined && nodes[next.nodeId] === undefined) delete next.nodeId;
    assistantIds.add(next.id);
    assistant.push(next);
    summary.addedAssistant += 1;
  }
  const mergedAssistant = assistant
    .sort((left, right) => left.at - right.at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .slice(-ASSISTANT_HISTORY_LIMIT);

  return {
    merged: {
      snapshot: { nodes, edges, states, batches, quizSessions, selfReports },
      // 视图栈用本地现场：远端的历史栈指向的会话/批次未必还在，恢复它只会得到死链。
      viewStack: [...local.viewStack],
      bookmarks,
      assistant: mergedAssistant,
    },
    summary,
    conflicts,
  };
}

/** 与 stateEvidencePriority 同口径，但只取「带 delta 的最高优先级」用于冲突判定。 */
function priorityOfEvidence(state: UserNodeState): number {
  let priority = 0;
  for (const evidence of state.evidence) {
    if (evidence.delta === undefined) continue;
    const value = EVIDENCE_PRIORITY[evidence.source];
    if (value > priority) priority = value;
  }
  return priority;
}

/** 把导出文件转成内存快照（覆盖导入用）。 */
export function snapshotFromExportBundle(bundle: ExportBundle): CognitionSnapshot {
  return {
    nodes: Object.fromEntries(bundle.nodes.map((node) => [node.id, node])),
    edges: [...bundle.edges],
    states: Object.fromEntries(bundle.states.map((state) => [state.nodeId, state])),
    batches: Object.fromEntries(bundle.batches.map((batch) => [batch.id, batch])),
    quizSessions: Object.fromEntries(bundle.quizSessions.map((session) => [session.id, session])),
    selfReports: [...bundle.selfReports],
  };
}

export interface ApplyOverwriteOptions {
  /** 覆盖前自动备份工作副本，默认 true（§6.5）。 */
  backup?: boolean;
  /**
   * 是否按文件还原设置，默认 false（m10449）。用户导入永远不动本机配置；
   * 只有「恢复覆盖前备份」传 true——那是整库回滚，设置也是现场的一部分。apiKey 始终保留本机值。
   */
  restoreSettings?: boolean;
}

/**
 * 覆盖导入（§6.5）：整库替换学习数据 + 恢复视图栈；**设置一律不动**（m10449，apiKey 自然也不会被覆盖）。
 * 只有 restoreSettings:true（恢复覆盖前备份）才按备份还原设置，且 apiKey 仍保留本机值。
 * 备份、清库、写入在同一个 Dexie 事务里：任何一步抛错都会整体回滚，不会留下半覆盖状态。
 */
/** 写入一份覆盖前备份，并只保留最近 BACKUP_RETAIN_COUNT 份（§6.5）。 */
async function createBackupRow(): Promise<void> {
  const existing = await defaultDb.backups.orderBy('at').toArray();
  const latest = existing.length > 0 ? existing[existing.length - 1]!.at : 0;
  // at 取单调递增：同一毫秒内连续覆盖也能稳定判断「哪份更新」。
  const at = Math.max(Date.now(), latest + 1);
  await defaultDb.backups.put({ id: newId('backup'), at, bundle: currentWorkspaceBundle() });
  const all = await defaultDb.backups.orderBy('at').toArray();
  const excess = all.length - BACKUP_RETAIN_COUNT;
  if (excess > 0) {
    await defaultDb.backups.bulkDelete(all.slice(0, excess).map((row) => row.id));
  }
}

/**
 * settingsStore.getState() 是「设置字段 + update/reset 两个 action 函数」的混合体，
 * 直接写 IndexedDB 会 DataCloneError。zSettings 不是 strictObject，parse 后只保留声明字段。
 */
function currentSettings(): Settings {
  return zSettings.parse(getSettings());
}

/** 当前内存状态的整体打包（备份只要数据，不需要 checksum）。 */
function currentWorkspaceBundle(): ExportBundle {
  const snapshot = cognitionSnapshot();
  return {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    exportedAt: Date.now(),
    // 备份只用于回滚，不参与校验和比对，checksum 留空。
    checksum: '',
    nodes: Object.values(snapshot.nodes),
    edges: snapshot.edges,
    states: Object.values(snapshot.states),
    batches: Object.values(snapshot.batches),
    quizSessions: Object.values(snapshot.quizSessions),
    selfReports: snapshot.selfReports,
    viewStack: useViewStore.getState().stack,
    // 内部备份要能完整回滚，所以仍带设置（用户导出文件不带，见 zExportBundle.settings 注释）。
    settings: toExportedSettings(currentSettings()),
    ...(useBookmarkStore.getState().bookmarks.length > 0
      ? { bookmarks: useBookmarkStore.getState().bookmarks }
      : {}),
    // 问答历史（M9）：备份恢复要能把它一起带回；空白历史不写这个键。
    ...(useAssistantStore.getState().messages.length > 0
      ? { assistant: toAssistantRecords(useAssistantStore.getState().messages) }
      : {}),
  };
}

export async function applyOverwrite(bundle: ExportBundle, opts: ApplyOverwriteOptions = {}): Promise<void> {
  // 自动保存可能正好握着一份覆盖前的旧快照：先让它落完并暂停，再整库替换，
  // 否则它可能在这个事务提交后把旧内存状态写回来。
  return runExclusiveWorkspaceWrite(() => applyOverwriteUnlocked(bundle, opts));
}

async function applyOverwriteUnlocked(bundle: ExportBundle, opts: ApplyOverwriteOptions = {}): Promise<void> {
  const backup = opts.backup ?? true;
  const snapshot = snapshotFromExportBundle(bundle);
  // 设置默认不动（m10449）：导入别人的数据不该改我的模型/主题/参数。
  const nextSettings: Settings | null =
    opts.restoreSettings === true && bundle.settings !== undefined
      // 两个 key（模型 / 助手）都只留在本机，导入别人的数据不会覆盖；其余字段缺省落回本机现状，
      // 再交给 zSettings.parse 补 M8.3/M9 新增的可选字段（旧导出没有这些键）。
      ? zSettings.parse({
          ...currentSettings(),
          ...bundle.settings,
          apiKey: currentSettings().apiKey,
          assistantApiKey: currentSettings().assistantApiKey,
        })
      : null;

  await defaultDb.transaction(
    'rw',
    [
      defaultDb.nodes,
      defaultDb.edges,
      defaultDb.states,
      defaultDb.batches,
      defaultDb.quizSessions,
      defaultDb.selfReports,
      defaultDb.viewStack,
      defaultDb.bookmarks,
      defaultDb.assistantMessages,
      defaultDb.settings,
      defaultDb.meta,
      defaultDb.backups,
    ],
    async () => {
      if (backup) await createBackupRow();
      await defaultDb.nodes.clear();
      await defaultDb.edges.clear();
      await defaultDb.states.clear();
      await defaultDb.batches.clear();
      await defaultDb.quizSessions.clear();
      await defaultDb.selfReports.clear();
      await defaultDb.viewStack.clear();
      await defaultDb.bookmarks.clear();
      await defaultDb.assistantMessages.clear();

      const nodes = Object.values(snapshot.nodes);
      if (nodes.length > 0) await defaultDb.nodes.bulkPut(nodes);
      if (snapshot.edges.length > 0) await defaultDb.edges.bulkAdd(snapshot.edges);
      const states = Object.values(snapshot.states);
      if (states.length > 0) await defaultDb.states.bulkPut(states);
      const batches = Object.values(snapshot.batches);
      if (batches.length > 0) await defaultDb.batches.bulkPut(batches);
      const sessions = Object.values(snapshot.quizSessions);
      if (sessions.length > 0) await defaultDb.quizSessions.bulkPut(sessions);
      if (snapshot.selfReports.length > 0) await defaultDb.selfReports.bulkAdd(snapshot.selfReports);
      if (bundle.viewStack.length > 0) await defaultDb.viewStack.bulkAdd(bundle.viewStack);
      const incomingBookmarks = bundle.bookmarks ?? [];
      if (incomingBookmarks.length > 0) await defaultDb.bookmarks.bulkPut(incomingBookmarks);
      const incomingAssistant = bundle.assistant ?? [];
      if (incomingAssistant.length > 0) await defaultDb.assistantMessages.bulkPut(incomingAssistant);

      if (nextSettings !== null) await defaultDb.settings.put({ key: SETTINGS_KEY, value: nextSettings });
      await defaultDb.meta.put({ key: LAST_SAVED_AT_KEY, value: Date.now() });
    },
  );

  useCognitionStore.getState().hydrate(snapshot);
  useViewStore.getState().hydrateStack(bundle.viewStack);
  // 覆盖导入 = 整库替换，书签也按文件走（文件里没有就是空清单）
  useBookmarkStore.getState().hydrate(bundle.bookmarks ?? []);
  // 问答历史（M9）同理：文件里没有就清空本地会话（备份恢复也走这条路径）
  useAssistantStore.getState().hydrate(bundle.assistant ?? []);
  // 设置：默认保持本机现状；仅恢复备份时按备份走，apiKey 永远保留本机值。
  if (nextSettings !== null) useSettingsStore.getState().update(nextSettings);
}

/** 列出覆盖前备份（新→旧，最多 BACKUP_RETAIN_COUNT 份），供「后悔药」UI（审计 MINOR-15）。 */
export async function listBackups(): Promise<BackupRow[]> {
  const rows = await defaultDb.backups.orderBy('at').toArray();
  return rows.reverse();
}

/** 恢复到某份覆盖前备份：先备份当前状态（恢复本身也可再撤销），再整库替换 + 恢复视图栈。 */
export async function restoreFromBackup(backupId: string): Promise<void> {
  const row = await defaultDb.backups.get(backupId);
  if (row === undefined) throw new Error('备份不存在或已被清理');
  await applyOverwrite(row.bundle, { backup: true, restoreSettings: true });
}
