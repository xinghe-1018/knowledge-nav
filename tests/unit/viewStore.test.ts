import { beforeEach, describe, expect, it } from 'vitest';
import type { ViewStackEntry } from '@/types';
import { useCognitionStore } from '@/stores/cognitionStore';
import { VIEW_STACK_LIMIT, currentView, useViewStore } from '@/stores/viewStore';
import { createConceptNode } from '@/types/factories';

function entry(nodeId: string): Omit<ViewStackEntry, 'viewId' | 'enteredAt'> {
  return { type: 'node-content', nodeId };
}

describe('viewStore 视图栈（OUTLINE §6.3 / H6）', () => {
  beforeEach(() => {
    useViewStore.getState().resetStack();
    useCognitionStore.getState().resetCognition();
  });

  it('push 后栈顶是当前视图；pop 回到上一层', () => {
    useViewStore.getState().pushView({ type: 'entry' });
    useViewStore.getState().pushView(entry('n1'));
    expect(currentView()?.nodeId).toBe('n1');

    const restored = useViewStore.getState().popView();
    expect(restored?.type).toBe('entry');
    expect(currentView()?.type).toBe('entry');
  });

  it('只剩根视图时 pop 返回 undefined 且不弹空', () => {
    useViewStore.getState().pushView({ type: 'entry' });
    expect(useViewStore.getState().popView()).toBeUndefined();
    expect(useViewStore.getState().stack).toHaveLength(1);
  });

  it('深度上限 50：超出丢弃最旧一层', () => {
    for (let i = 0; i < VIEW_STACK_LIMIT + 5; i += 1) {
      useViewStore.getState().pushView(entry(`n${i}`));
    }
    const { stack } = useViewStore.getState();
    expect(stack).toHaveLength(VIEW_STACK_LIMIT);
    expect(stack[0].nodeId).toBe('n5');
    expect(stack[stack.length - 1].nodeId).toBe(`n${VIEW_STACK_LIMIT + 4}`);
  });

  it('刷新只更新当前 entry 的 batchId，不压栈', () => {
    useViewStore.getState().pushView(entry('n1'));
    useViewStore.getState().updateTopBatch('batch-2');
    expect(useViewStore.getState().stack).toHaveLength(1);
    expect(currentView()?.batchId).toBe('batch-2');
  });

  it('setScrollTop 只改栈顶', () => {
    useViewStore.getState().pushView(entry('n1'));
    useViewStore.getState().pushView(entry('n2'));
    useViewStore.getState().setScrollTop(120);
    const { stack } = useViewStore.getState();
    expect(stack[0].scrollTop).toBeUndefined();
    expect(stack[1].scrollTop).toBe(120);
  });

  it('回退只退视图：cognitionStore 不被修改（H6）', () => {
    useViewStore.getState().pushView({ type: 'entry' });
    const node = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);
    useCognitionStore.getState().appendEvidence(node.id, {
      source: 'user-mark',
      at: Date.now(),
      detail: '用户标记：理解',
      delta: { mastery: 'understood', confidence: 0.95 },
    });
    const before = JSON.stringify(useCognitionStore.getState());

    useViewStore.getState().pushView(entry(node.id));
    useViewStore.getState().popView();

    expect(JSON.stringify(useCognitionStore.getState())).toBe(before);
  });
});
