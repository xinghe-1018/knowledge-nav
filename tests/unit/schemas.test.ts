import { describe, expect, it } from 'vitest';
import {
  zConceptNode,
  zEdge,
  zExportBundle,
  zExportedSettings,
  zQuizItem,
  zSettings,
} from '@/types/schemas';
import { toExportedSettings } from '@/types/factories';
import { DEFAULT_SETTINGS } from '@/stores/settingsStore';

const checksum = 'a'.repeat(64);

function validNode() {
  return {
    id: 'node-1',
    canonicalKey: '梯度下降',
    label: '梯度下降',
    aliases: [],
    kind: 'keyword' as const,
    granularity: 2,
    parentIds: ['node-0'],
    provenance: { model: 'mock', promptVersion: 'm0-1', generatedAt: 1 },
  };
}

describe('核心 schema（OUTLINE §5）', () => {
  it('ConceptNode 合法数据通过', () => {
    expect(zConceptNode.parse(validNode()).canonicalKey).toBe('梯度下降');
  });

  it('ConceptNode 非法 kind 被拒', () => {
    expect(() => zConceptNode.parse({ ...validNode(), kind: 'chapter' })).toThrow();
  });

  it('非法 mastery 被拒（枚举约束）', () => {
    expect(() =>
      zConceptNode.parse({
        ...validNode(),
        content: { markdown: 'x', sources: [], confidence: 'certain', cachedAt: 1 },
      }),
    ).toThrow();
  });

  it('Edge 只接受 §5 的五种关系', () => {
    expect(zEdge.parse({ from: 'a', to: 'b', type: 'prerequisite' })).toBeTruthy();
    expect(() => zEdge.parse({ from: 'a', to: 'b', type: 'depends' })).toThrow();
  });

  it('QuizItem 难度只接受 1–5', () => {
    const base = {
      id: 'q1',
      type: 'mcq' as const,
      targetCanonicalKey: '梯度下降',
      prompt: '题干',
      options: ['A', 'B', 'C', 'D'],
      answer: 'A',
      explanation: '解析',
    };
    expect(zQuizItem.parse({ ...base, difficulty: 3 }).difficulty).toBe(3);
    expect(() => zQuizItem.parse({ ...base, difficulty: 6 })).toThrow();
  });

  it('Settings 候选数限制 3–8、预算必须为正', () => {
    const settings = {
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      mockMode: true,
      candidateCount: 5,
      quizMaxQuestions: 8,
      tokenBudget: 200000,
      theme: 'light' as const,
    };
    expect(zSettings.parse(settings).candidateCount).toBe(5);
    expect(() => zSettings.parse({ ...settings, candidateCount: 2 })).toThrow();
    expect(() => zSettings.parse({ ...settings, candidateCount: 9 })).toThrow();
    expect(() => zSettings.parse({ ...settings, tokenBudget: 0 })).toThrow();
  });

  it('导出设置不含 apiKey（铁律 5）', () => {
    // 误把整份 Settings 交给导出 schema：strictObject 直接报错，绝不静默携带 apiKey。
    expect(() => zExportedSettings.parse(DEFAULT_SETTINGS)).toThrow();

    const exported = toExportedSettings({ ...DEFAULT_SETTINGS, apiKey: 'sk-should-be-stripped' });
    expect('apiKey' in exported).toBe(false);
    expect(zExportedSettings.parse(exported)).toEqual(exported);
  });

  it('ExportBundle 校验 checksum 为 64 位小写 hex', () => {
    const bundle = {
      schemaVersion: 1 as const,
      appVersion: '0.1.0',
      exportedAt: 1,
      checksum,
      nodes: [],
      edges: [],
      states: [],
      batches: [],
      quizSessions: [],
      selfReports: [],
      viewStack: [],
      settings: {
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        mockMode: true,
        candidateCount: 5,
        quizMaxQuestions: 8,
        tokenBudget: 200000,
        theme: 'light' as const,
      },
    };
    expect(zExportBundle.parse(bundle).schemaVersion).toBe(1);
    expect(() => zExportBundle.parse({ ...bundle, checksum: 'abc' })).toThrow();
    expect(() => zExportBundle.parse({ ...bundle, schemaVersion: 2 })).toThrow();
  });
});
