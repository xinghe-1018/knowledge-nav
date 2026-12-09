import { beforeEach, describe, expect, it } from 'vitest';
import { useCognitionStore } from '@/stores/cognitionStore';
import { PROMPT_VERSION } from '@/lib/constants';
import { createCandidateItem, createConceptNode } from '@/types/factories';

describe('cognitionStore 骨架（OUTLINE §6.4）', () => {
  beforeEach(() => {
    useCognitionStore.getState().resetCognition();
  });

  it('upsertNode 写入并按 id 覆盖', () => {
    const node = createConceptNode({ label: '梯度下降', kind: 'keyword', granularity: 2 });
    useCognitionStore.getState().upsertNode(node);
    useCognitionStore.getState().upsertNode({ ...node, summary: '一句话简介' });
    expect(useCognitionStore.getState().nodes[node.id]?.summary).toBe('一句话简介');
    expect(Object.keys(useCognitionStore.getState().nodes)).toHaveLength(1);
  });

  it('ensureState 惰性创建且不重复写入', () => {
    const first = useCognitionStore.getState().ensureState('n1');
    const second = useCognitionStore.getState().ensureState('n1');
    expect(first.mastery).toBe('unknown');
    expect(second).toBe(first);
    expect(Object.keys(useCognitionStore.getState().states)).toHaveLength(1);
  });

  it('appendEvidence 追加证据并应用 delta', () => {
    useCognitionStore.getState().appendEvidence('n1', {
      source: 'quiz',
      at: 1000,
      detail: 'quiz d3 答对',
      delta: { mastery: 'understood', confidence: 0.7 },
    });
    useCognitionStore.getState().appendEvidence('n1', {
      source: 'behavior',
      at: 2000,
      detail: '阅读 30s',
    });
    const state = useCognitionStore.getState().states.n1;
    expect(state?.evidence).toHaveLength(2);
    expect(state?.mastery).toBe('understood');
    expect(state?.confidence).toBe(0.7);
    expect(state?.lastVisitedAt).toBe(2000);
  });

  it('addEdge 按 from+to+type 去重', () => {
    useCognitionStore.getState().addEdge({ from: 'a', to: 'b', type: 'related' });
    useCognitionStore.getState().addEdge({ from: 'a', to: 'b', type: 'related' });
    useCognitionStore.getState().addEdge({ from: 'a', to: 'b', type: 'prerequisite' });
    expect(useCognitionStore.getState().edges).toHaveLength(2);
  });

  it('recordTermOpen 去重并把 exposure 提到 seen', () => {
    useCognitionStore.getState().recordTermOpen('n1', '偏导数');
    useCognitionStore.getState().recordTermOpen('n1', '偏导数');
    useCognitionStore.getState().recordTermOpen('n1', '链式法则');
    const state = useCognitionStore.getState().states.n1;
    expect(state?.termOpenedKeys).toEqual(['偏导数', '链式法则']);
    expect(state?.exposure).toBe('seen');
  });

  it('工厂函数：canonicalKey 归一化 + 候选默认字段', () => {
    const node = createConceptNode({ label: 'Gradient Descent', kind: 'keyword', granularity: 1 });
    expect(node.canonicalKey).toBe('gradientdescent');
    expect(node.parentIds).toEqual([]);
    expect(node.provenance.promptVersion).toBe(PROMPT_VERSION);

    const item = createCandidateItem({
      label: '梯度下降',
      direction: 'vertical',
      relation: 'subtopic',
      reason: '往下钻',
    });
    expect(item.canonicalKey).toBe('梯度下降');
    expect(item.direction).toBe('vertical');
  });
});
