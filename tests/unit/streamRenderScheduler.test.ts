import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStreamRenderScheduler } from '@/lib/streamRenderScheduler';

afterEach(() => {
  vi.useRealTimers();
});

describe('流式正文显示调度', () => {
  it('同一窗口里的高频快照只提交最后一次，不丢最终累计文本', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const emitted: string[] = [];
    const scheduler = createStreamRenderScheduler((text) => emitted.push(text));
    scheduler.schedule('a');
    vi.advanceTimersByTime(0);
    expect(emitted).toEqual(['a']);
    scheduler.schedule('ab');
    scheduler.schedule('abc');
    scheduler.schedule('abcd');
    vi.advanceTimersByTime(99);
    expect(emitted).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['a', 'abcd']);
    scheduler.schedule('abcde');
    vi.advanceTimersByTime(50);
    scheduler.cancel();
    vi.advanceTimersByTime(500);
    expect(emitted).toEqual(['a', 'abcd']);
  });
});
