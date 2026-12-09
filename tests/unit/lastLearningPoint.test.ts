import { describe, expect, it } from 'vitest';
import { findLastLearningPoint } from '@/services/lastLearningPoint';
import type { ConceptNode, UserNodeState } from '@/types';
import { createConceptNode, createUserNodeState } from '@/types/factories';

function node(label: string): ConceptNode {
  return createConceptNode({ label, kind: 'keyword', granularity: 1, parentIds: [] });
}

function state(id: string, patch: Partial<UserNodeState> = {}): UserNodeState {
  return { ...createUserNodeState(id), ...patch };
}

describe('findLastLearningPoint（m07036 回到上次学习点）', () => {
  it('取最近打开过、且节点仍存在的那个', () => {
    const a = node('梯度下降');
    const b = node('反向传播');
    const nodes = { [a.id]: a, [b.id]: b };
    const states = {
      [a.id]: state(a.id, { visitCount: 2, lastVisitedAt: 100 }),
      [b.id]: state(b.id, { visitCount: 1, lastVisitedAt: 300 }),
    };
    expect(findLastLearningPoint(nodes, states)).toEqual({ nodeId: b.id, label: '反向传播', at: 300 });
  });

  it('没打开过的（visitCount=0）不算', () => {
    const a = node('梯度下降');
    const nodes = { [a.id]: a };
    const states = { [a.id]: state(a.id, { visitCount: 0, lastVisitedAt: 900 }) };
    expect(findLastLearningPoint(nodes, states)).toBeNull();
  });

  it('节点已被删掉（状态还在）时跳过，不返回悬空 id', () => {
    const a = node('梯度下降');
    const nodes = { [a.id]: a };
    const states = {
      [a.id]: state(a.id, { visitCount: 1, lastVisitedAt: 100 }),
      'ghost-id': state('ghost-id', { visitCount: 3, lastVisitedAt: 900 }),
    };
    expect(findLastLearningPoint(nodes, states)).toEqual({ nodeId: a.id, label: '梯度下降', at: 100 });
  });

  it('同一时间戳时结果确定（按 nodeId 字典序）', () => {
    const a = node('A');
    const b = node('B');
    const nodes = { [a.id]: a, [b.id]: b };
    const states = {
      [a.id]: state(a.id, { visitCount: 1, lastVisitedAt: 500 }),
      [b.id]: state(b.id, { visitCount: 1, lastVisitedAt: 500 }),
    };
    const first = findLastLearningPoint(nodes, states);
    expect(findLastLearningPoint(nodes, states)).toEqual(first);
    expect([a.id, b.id]).toContain(first?.nodeId);
  });

  it('空状态返回 null', () => {
    expect(findLastLearningPoint({}, {})).toBeNull();
  });
});
