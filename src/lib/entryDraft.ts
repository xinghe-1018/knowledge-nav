/**
 * 入口向导的会话草稿：只放 sessionStorage，不落 Dexie/导出，关闭标签页即清。
 * 目的：从入口去自述确认页再返回时，不丢已选方向和尚未提交的自述。
 * 这里存储的是用户原文，不做跨会话保留；也不进入 URL。
 */
export const ENTRY_DRAFT_STORAGE_KEY = 'kn.entry-draft.v1';

export interface EntryDraft {
  step: 1 | 2;
  path: string[];
  report: string;
}

type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserSession(): SessionStorageLike | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    // 隐私模式/沙箱可禁用 storage；这里只是体验增强，不能因此让入口报错。
    return null;
  }
}

/** 读回并校验草稿；损坏/旧格式一律当没有，不让坏 JSON 影响入口。 */
export function parseEntryDraft(raw: string | null): EntryDraft | null {
  if (raw === null || raw === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.report !== 'string' || !Array.isArray(record.path)) return null;
    const path = record.path;
    if (path.length > 16) return null;
    if (!path.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 200)) return null;
    const step = record.step === 2 && path.length > 0 ? 2 : 1;
    return { step, path: path as string[], report: record.report };
  } catch {
    return null;
  }
}

export function readEntryDraft(storage: SessionStorageLike | null = browserSession()): EntryDraft | null {
  if (storage === null) return null;
  try {
    return parseEntryDraft(storage.getItem(ENTRY_DRAFT_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveEntryDraft(draft: EntryDraft, storage: SessionStorageLike | null = browserSession()): void {
  if (storage === null) return;
  try {
    storage.setItem(ENTRY_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // 配额/禁用 storage 时静默降级：向导本次仍可用，只是返回不能恢复。
  }
}

export function clearEntryDraft(storage: SessionStorageLike | null = browserSession()): void {
  if (storage === null) return;
  try {
    storage.removeItem(ENTRY_DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

