/**
 * 保存位置（2026-12-08 用户 m03170：「成本位置的这些生成内容给一个选择其他位置和更改默认位置的选项」）。
 *
 * 纯前端能做的两件事：
 * 1) 每次保存时临时改位置 —— File System Access 的 showSaveFilePicker（浏览器原生「另存为」）；
 * 2) 更改默认位置 —— showDirectoryPicker 选一个文件夹，handle 存进独立 IndexedDB，
 *    之后「导出」与「导出生成内容」直接写进那个文件夹，不再落到浏览器下载目录。
 *
 * 降级：浏览器不支持（Firefox/Safari）或用户拒绝授权 → 一律退回普通下载（<a download>），
 * 行为与改造前完全一致，不能让「导出」因为新功能变成不可用。
 */

const DB_NAME = 'kn-file-target';
const DB_VERSION = 1;
const STORE = 'handles';
const DEFAULT_DIR_KEY = 'default-directory';

export interface SaveResult {
  /** directory = 写进你选的默认文件夹；picker = 本次临时选的位置；download = 浏览器下载目录。 */
  where: 'directory' | 'picker' | 'download';
  /** 文件夹名 / 文件名，用于界面回执。 */
  target?: string;
  /** 有值表示降级原因（例如权限没给、写入失败），界面仍按 where 报告结果。 */
  error?: string;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}

interface DirectoryPickerOptions {
  id?: string;
  mode?: 'read' | 'readwrite';
}

interface PermissionCapableHandle {
  queryPermission?: (descriptor?: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  name: string;
}

type FsPickerWindow = Window & {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options?: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>;
};

function pickerWindow(): FsPickerWindow | null {
  return typeof window === 'undefined' ? null : (window as FsPickerWindow);
}

/** 「另存到其他位置」是否可用（Chromium / Edge）。 */
export function canPickSaveFile(): boolean {
  return typeof pickerWindow()?.showSaveFilePicker === 'function';
}

/** 「选择默认文件夹」是否可用（Chromium / Edge）。 */
export function canPickDirectory(): boolean {
  return typeof pickerWindow()?.showDirectoryPicker === 'function';
}

/* ------------------------------ IndexedDB ------------------------------ */

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (db === null) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(STORE, mode);
          const request = run(tx.objectStore(STORE));
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
          tx.oncomplete = () => db.close();
          tx.onabort = () => db.close();
        } catch {
          db.close();
          resolve(null);
        }
      }),
  );
}

/** 读取已记住的默认保存文件夹（没有则 null）。 */
export async function getDefaultDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const value = await withStore<FileSystemDirectoryHandle | undefined>('readonly', (store) => store.get(DEFAULT_DIR_KEY));
  return value ?? null;
}

async function putDefaultDirectory(handle: FileSystemDirectoryHandle): Promise<void> {
  await withStore('readwrite', (store) => store.put(handle, DEFAULT_DIR_KEY));
}

/** 忘记默认保存位置（之后回到浏览器下载目录）。 */
export async function clearDefaultDirectory(): Promise<void> {
  await withStore('readwrite', (store) => store.delete(DEFAULT_DIR_KEY));
}

/** 授权状态；'prompt' 表示还没给过（需要在点击里 requestPermission 才会弹窗）。 */
async function permissionOf(handle: FileSystemHandle): Promise<PermissionState | 'unknown'> {
  const capable = handle as PermissionCapableHandle;
  if (typeof capable.queryPermission !== 'function') return 'unknown';
  try {
    return await capable.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'unknown';
  }
}

async function ensureWritePermission(handle: FileSystemHandle): Promise<boolean> {
  const capable = handle as PermissionCapableHandle;
  const state = await permissionOf(handle);
  if (state === 'granted') return true;
  if (typeof capable.requestPermission !== 'function') return state === 'unknown';
  try {
    return (await capable.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

/* ------------------------------ 保存 ------------------------------ */

/** 普通下载（改造前的行为）：挂到文档里再点，延迟 revoke 避免 Chromium 取消下载。 */
export function downloadBlob(blob: Blob, filename: string): SaveResult {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { where: 'download', target: filename };
}

async function writeToFileHandle(fileHandle: FileSystemFileHandle, blob: Blob): Promise<void> {
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function writeToDirectory(directory: FileSystemDirectoryHandle, blob: Blob, filename: string): Promise<void> {
  await writeToFileHandle(await directory.getFileHandle(filename, { create: true }), blob);
}

/**
 * 保存到默认文件夹；没有默认文件夹 / 没授权 / 写入失败 → 退回浏览器下载（结果里带 error 说明）。
 */
export async function saveBlob(blob: Blob, filename: string): Promise<SaveResult> {
  const directory = await getDefaultDirectory();
  if (directory === null) return downloadBlob(blob, filename);
  if (!(await ensureWritePermission(directory))) {
    return { ...downloadBlob(blob, filename), error: '默认保存位置还没授权（浏览器要求每次会话重新确认），这次先存到下载目录。' };
  }
  try {
    await writeToDirectory(directory, blob, filename);
    return { where: 'directory', target: directory.name };
  } catch {
    return { ...downloadBlob(blob, filename), error: '写入「' + directory.name + '」失败，这次先存到下载目录。' };
  }
}

/** 本次临时选位置（浏览器「另存为」）；不支持或用户取消 → 下载。 */
export async function saveBlobAs(blob: Blob, filename: string, description = 'JSON 文件'): Promise<SaveResult> {
  const win = pickerWindow();
  if (typeof win?.showSaveFilePicker !== 'function') return downloadBlob(blob, filename);
  try {
    const handle = await win.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description, accept: { 'application/json': ['.json'] } }],
    });
    await writeToFileHandle(handle, blob);
    return { where: 'picker', target: handle.name };
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === 'AbortError') return { where: 'picker', target: filename, error: '已取消，没有保存。' };
    return downloadBlob(blob, filename);
  }
}

/** 选一个文件夹作为默认保存位置；用户取消返回 null。 */
export async function chooseDefaultDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const win = pickerWindow();
  if (typeof win?.showDirectoryPicker !== 'function') return null;
  try {
    const handle = await win.showDirectoryPicker({ id: 'kn-save-target', mode: 'readwrite' });
    await ensureWritePermission(handle);
    await putDefaultDirectory(handle);
    return handle;
  } catch {
    return null;
  }
}
