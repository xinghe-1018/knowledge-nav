import { describe, expect, it } from 'vitest';
import {
  ENTRY_DRAFT_STORAGE_KEY,
  clearEntryDraft,
  parseEntryDraft,
  readEntryDraft,
  saveEntryDraft,
  type EntryDraft,
} from '@/lib/entryDraft';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe('入口向导会话草稿', () => {
  it('保存并读回方向路径、步骤与自述原文', () => {
    const storage = memoryStorage();
    const draft: EntryDraft = { step: 2, path: ['计算机', '机器学习'], report: '学过梯度下降，数学比较模糊。' };
    saveEntryDraft(draft, storage);
    expect(storage.data.has(ENTRY_DRAFT_STORAGE_KEY)).toBe(true);
    expect(readEntryDraft(storage)).toEqual(draft);
  });

  it('清空只删这条会话草稿，不碰其他键', () => {
    const storage = memoryStorage();
    storage.setItem('other', 'keep');
    saveEntryDraft({ step: 1, path: [], report: 'abc' }, storage);
    clearEntryDraft(storage);
    expect(readEntryDraft(storage)).toBeNull();
    expect(storage.getItem('other')).toBe('keep');
  });

  it('损坏 JSON / 非法结构一律当没有，不让旧草稿打断入口', () => {
    expect(parseEntryDraft('{broken')).toBeNull();
    expect(parseEntryDraft('null')).toBeNull();
    expect(parseEntryDraft('[]')).toBeNull();
    expect(parseEntryDraft(JSON.stringify({ path: ['x'], report: 1 }))).toBeNull();
    expect(parseEntryDraft(JSON.stringify({ path: [''], report: 'abc' }))).toBeNull();
  });

  it('第一步或空路径时步骤归一到 1，有路径的第二步才保留 2', () => {
    expect(parseEntryDraft(JSON.stringify({ step: 2, path: [], report: 'abc' }))?.step).toBe(1);
    expect(parseEntryDraft(JSON.stringify({ step: 2, path: ['数学'], report: 'abc' }))?.step).toBe(2);
    expect(parseEntryDraft(JSON.stringify({ step: 9, path: ['数学'], report: 'abc' }))?.step).toBe(1);
  });

  it('storage 抛异常时读取返回 null，写入/清除不抛（安全降级）', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(readEntryDraft(broken)).toBeNull();
    expect(() => saveEntryDraft({ step: 1, path: [], report: 'abc' }, broken)).not.toThrow();
    expect(() => clearEntryDraft(broken)).not.toThrow();
    expect(readEntryDraft(null)).toBeNull();
    expect(() => saveEntryDraft({ step: 1, path: [], report: 'abc' }, null)).not.toThrow();
  });
});

