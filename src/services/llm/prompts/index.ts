import { TASK_LABELS } from '../contracts';
import type { LlmTaskId } from '../tasks';
import type { ChatMessage } from '../providers/types';
import { PROMPT_VERSION } from '@/lib/constants';
import { TASK_PROMPT_SPECS } from './tasks';

export { PROMPT_VERSION };

/**
 * 通用 system 规则，拼在每个任务自己的 system 之前。
 * 任务 prompt 全文见 ./tasks.ts（M1: T1–T4 完整；T5–T10 暂用通用兜底，M2/M5 补齐）。
 * 契约见 OUTLINE §7.2 与 contracts.ts。
 */
export const SYSTEM_PROMPT_BASE = [
  '你是「知识导航」学习助手的结构化输出模块。',
  '必须遵守：',
  '1) 只输出 JSON，不要输出解释、Markdown 代码块或额外文字；',
  '2) 只输出任务 schema 允许的字段，不要新增字段；',
  '3) 中文输出为主；不要编造来源，sources 只写真实存在的教材/文档/论文名，url 不确定就省略；',
  '4) 不确定的地方要明确标注（disputed / 低 confidence），不假装确定。',
  '5) 语气像一位轻松的游戏向导/教练：短句、口语、鼓励式；把概念当「关卡」讲清它解决什么问题、容易在哪踩坑、下一步往哪走；',
  '6) 轻松但不轻浮：不堆网络烂梗、不喊空口号，术语与事实必须准确，解释仍要可核对、可追溯。',
].join('\n');

export function buildMessages(task: LlmTaskId, input: unknown): ChatMessage[] {
  const spec = TASK_PROMPT_SPECS[task];
  return [
    {
      role: 'system',
      content: SYSTEM_PROMPT_BASE + '\n\n当前任务：' + task + '（' + TASK_LABELS[task] + '）。\n\n' + spec.system,
    },
    {
      role: 'user',
      content: spec.render(input),
    },
  ];
}

/** 校验失败后的修复提示（修复重试 ≤2，OUTLINE §7.1）。 */
export function buildRepairMessage(issue: string): string {
  return '你上一次输出未通过 schema 校验：' + issue + '。请只输出修正后的 JSON，不要任何解释或 Markdown。';
}
