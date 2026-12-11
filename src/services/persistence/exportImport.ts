/**
 * 导出 / 导入文件（OUTLINE §5 / §6.5 / §10，M4）。
 *
 * 导出：ExportBundle + SHA-256(规范化 JSON，不含 checksum)；
 *       **只装学习数据，不含任何设置**（m10449）：用户画像/自述、节点与正文、边、掌握状态、
 *       候选批、测量记录、书签、视图栈。模型/主题/参数属于本机配置，不跟着数据走；apiKey 自然也不在（铁律 5）。
 * 导入：zExportBundle 校验 → schemaVersion 检查 → 重算 checksum，逐层给出明确中文错误。
 *
 * 规范化 JSON 与 JSON.stringify 语义对齐（对象键排序、去空白、undefined 字段略过），
 * 这样「内存对象算出的 checksum」与「文件解析后再算」必然一致。
 */
import { APP_VERSION } from '@/lib/constants';
import { ASSISTANT_HISTORY_LIMIT, toAssistantRecords, useAssistantStore } from '@/stores/assistantStore';
import type { Bookmark, ConceptNode, ExportBundle, ViewStackEntry } from '@/types';
import { zExportBundle, type AssistantMessageRecord } from '@/types/schemas';
import type { CognitionSnapshot } from './db';

/** 除 checksum 外的导出内容（算校验和时用）。 */
export type ExportBundlePayload = Omit<ExportBundle, 'checksum'>;

export interface BuildExportBundleOptions {
  /** 是否带节点正文缓存，默认 true（导出即学习记录，§10）。 */
  includeContent?: boolean;
  /** 想学书签（m09891）；空清单时不写这个键，旧文件与新文件双向兼容（见 zExportBundle.bookmarks 注释）。 */
  bookmarks?: Bookmark[];
  /**
   * 随身问答历史（M9）。缺省从 assistantStore 现读（导出按钮的调用点很多，不该每个都记得传）；
   * 合并导入时由 planMerge 的结果显式传入（见 mergeEngine.currentWorkspaceBundle 的注释）。
   */
  assistant?: AssistantMessageRecord[];
}

/**
 * 稳定序列化：对象键排序、无空白、undefined 字段按 JSON.stringify 语义略过。
 * 只用于 checksum（非安全哈希的前置规范化）。
 */
export function stableStringify(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'number') return JSON.stringify(Number.isFinite(value) ? value : null) ?? 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map((item) => stableStringify(item)).join(',') + ']';
  if (value instanceof Date) return JSON.stringify(value.toISOString()) ?? 'null';

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableStringify(record[key])).join(',') + '}';
}

const textEncoder = new TextEncoder();

/** SHA-256 → 小写十六进制（Web Crypto；浏览器与 Node 24 均可用）。 */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) {
    throw new Error('当前环境不支持 Web Crypto，无法计算导出文件校验和');
  }
  const digest = await subtle.digest('SHA-256', textEncoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function stripNodeContent(node: ConceptNode): ConceptNode {
  const { content, ...rest } = node;
  void content;
  return rest;
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byNodeId(a: { nodeId: string }, b: { nodeId: string }): number {
  return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
}

/**
 * 组装导出文件（只含学习数据，不含设置与 apiKey；checksum 覆盖除自身外的全部字段）。
 * 数组做稳定排序，让「同一份数据」导出两次除 exportedAt 外内容一致。
 */
export async function buildExportBundle(
  snapshot: CognitionSnapshot,
  viewStack: ViewStackEntry[],
  opts: BuildExportBundleOptions = {},
): Promise<ExportBundle> {
  const includeContent = opts.includeContent ?? true;
  const bookmarks = [...(opts.bookmarks ?? [])].sort(byId);
  const assistantRows = (opts.assistant ?? toAssistantRecords(useAssistantStore.getState().messages))
    .slice(-ASSISTANT_HISTORY_LIMIT)
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const nodes = Object.values(snapshot.nodes)
    .map((node) => (includeContent ? node : stripNodeContent(node)))
    .sort(byId);

  const payload: ExportBundlePayload = {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    exportedAt: Date.now(),
    nodes,
    edges: [...snapshot.edges].sort((a, b) => {
      const left = a.from + '|' + a.to + '|' + a.type;
      const right = b.from + '|' + b.to + '|' + b.type;
      return left < right ? -1 : left > right ? 1 : 0;
    }),
    states: Object.values(snapshot.states).sort(byNodeId),
    batches: Object.values(snapshot.batches).sort(byId),
    quizSessions: Object.values(snapshot.quizSessions).sort(byId),
    selfReports: [...snapshot.selfReports],
    viewStack: [...viewStack],
    // 空清单不写键：旧导出文件没有 bookmarks/assistant，重算 checksum 时也不能凭空多出一个 []。
    ...(bookmarks.length > 0 ? { bookmarks } : {}),
    ...(assistantRows.length > 0 ? { assistant: assistantRows } : {}),
  };

  const checksum = await sha256Hex(stableStringify(payload));
  return { ...payload, checksum };
}

export type VerifyExportBundleResult =
  | { ok: true; bundle: ExportBundle }
  | { ok: false; code: 'schema' | 'version' | 'checksum'; message: string };

/** schemaVersion 只支持 1；不支持版本给出明确中文提示，而不是笼统的「格式错误」。 */
function readSchemaVersion(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return undefined;
  return (input as Record<string, unknown>).schemaVersion;
}

function describeIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || '(root)'}：${issue.message}`)
    .join('；');
}

/**
 * 校验导入文件：版本 → schema → checksum（顺序固定，错误码对应 UI 文案）。
 * 注意 checksum 重算基于 zod 解析后的对象；文件必须由本应用同版本导出（含全部默认字段）。
 */
export async function verifyExportBundle(input: unknown): Promise<VerifyExportBundleResult> {
  const rawVersion = readSchemaVersion(input);
  if (rawVersion !== undefined && rawVersion !== 1) {
    return {
      ok: false,
      code: 'version',
      message:
        '不支持的导出文件版本：' +
        String(rawVersion) +
        '（当前仅支持 schemaVersion 1，请升级应用或换用对应版本导出的文件）',
    };
  }

  const parsed = zExportBundle.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'schema',
      message: '导出文件格式不合法：' + describeIssues(parsed.error.issues),
    };
  }

  const bundle = parsed.data;
  const { checksum, ...rest } = bundle;
  const expected = await sha256Hex(stableStringify(rest));
  if (expected !== checksum) {
    return {
      ok: false,
      code: 'checksum',
      message: '校验和不匹配：文件内容可能被修改或损坏，请重新导出后再导入',
    };
  }

  return { ok: true, bundle };
}

/**
 * 导出文件名（本地时间，§9.8）：knowledge-nav-YYYYMMDD-HHmm.json。
 * 带时分是为了同一天多次导出不互相覆盖（工作副本导出是用户的数据层）。
 */
export function exportFileName(now: number = Date.now()): string {
  const date = new Date(now);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp =
    String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' + pad(date.getHours()) + pad(date.getMinutes());
  return 'knowledge-nav-' + stamp + '.json';
}
