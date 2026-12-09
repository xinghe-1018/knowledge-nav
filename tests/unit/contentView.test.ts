import { describe, expect, it } from 'vitest';
import { isContentUpdating, shouldShowContentSkeleton } from '@/lib/contentView';

describe('节点正文的加载态（m08594）', () => {
  it('没有正文时才显示骨架', () => {
    expect(shouldShowContentSkeleton({ hasContent: false, contentLoading: true, streamingLength: 0 })).toBe(true);
  });

  it('已有正文、正在后台重新生成时不显示骨架（回归：加载过的内容不该再出现骨架）', () => {
    expect(shouldShowContentSkeleton({ hasContent: true, contentLoading: true, streamingLength: 0 })).toBe(false);
  });

  it('流式增量已经到了就不再用骨架（正文看着在长）', () => {
    expect(shouldShowContentSkeleton({ hasContent: false, contentLoading: true, streamingLength: 12 })).toBe(false);
  });

  it('已加载完（loading=false）不显示骨架', () => {
    expect(shouldShowContentSkeleton({ hasContent: false, contentLoading: false, streamingLength: 0 })).toBe(false);
  });

  it('已有正文 + 重新生成中 → 显示「更新中」', () => {
    expect(isContentUpdating({ hasContent: true, contentLoading: true })).toBe(true);
    expect(isContentUpdating({ hasContent: true, contentLoading: false })).toBe(false);
    expect(isContentUpdating({ hasContent: false, contentLoading: true })).toBe(false);
  });
});
