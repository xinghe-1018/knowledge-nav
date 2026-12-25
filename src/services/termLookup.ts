/**
 * 术语简介（T7）与术语详细（T8）（OUTLINE §7.2 / §9.4 术语悬浮窗 / §9.5，M2；m11613 起简介与详解都在悬浮窗里）。
 *
 * 缓存完全交给网关（§7.1：T7/T8 都是 cacheable，键含 termKey + context 指纹，见 gateway 的
 * contentKeyOf）：同 termKey 第二次调用命中网关缓存、不再烧 token，所以本层不另建持久缓存，
 * 只保留一份「内存最近一次简介」让术语悬浮窗秒开（peekTermBrief）。
 *
 * 铁律 3/4：输出一律由网关过 zod 校验；本层只做装配 —— sources 补 verified:false（§5 / §8），
 * 不臆造 T8 契约里没有的字段（比如 disputed）。
 */
import { llmGateway, toContentSources } from '@/services/llm';
import type { LlmGateway } from '@/services/llm';
import { canonicalKeyIfExisting } from '@/services/identity';
import type { NodeContent } from '@/types';

export interface TermLookupOptions {
  /** 注入网关（测试 / 离线装配用）；缺省用全局 llmGateway。 */
  gateway?: LlmGateway;
  /** 关闭悬浮窗/切换页面时取消尚未完成的 T7/T8。 */
  signal?: AbortSignal;
}

/** T7/T8 的共同输入（OUTLINE §7.2：术语 key + label + 所在节点上下文）。 */
export interface TermQueryInput {
  termKey: string;
  label: string;
  context: string;
}

/** termKey → 最近一次简介（进程内内存，术语悬浮窗秒开用；导入/重置时可用 clearTermBriefMemory 清空）。 */
const briefMemory = new Map<string, string>();

/**
 * M7.3③ 术语侧归一：同义术语（「LLM」vs「大语言模型」）如果已有概念节点（确定性命中 / 别名 /
 * 判决缓存 target），就用那条节点的 canonicalKey 当 T7/T8 的缓存键 —— 同一个概念第二次问
 * 命中网关缓存、不再烧 token；没有既有节点则原样用 termKey（不改既有行为）。
 *
 * 只走同步判定（确定性层 + 判决缓存），**不在这里调 T9**：简介弹窗必须秒开，不该等模型。
 */
function normalizeTermKey(termKey: string): string {
  return canonicalKeyIfExisting(termKey) ?? termKey;
}

/**
 * 加载术语简介（T7，≤60 字）：返回简介文本与「本次是否命中网关缓存」。
 * 结果同时写入内存，供 peekTermBrief 秒开。
 */
export async function loadTermBrief(
  input: TermQueryInput,
  options: TermLookupOptions = {},
): Promise<{ brief: string; cached: boolean }> {
  const gateway = options.gateway ?? llmGateway;
  const lookupKey = normalizeTermKey(input.termKey);
  const result = await gateway.run(
    'T7',
    {
      termKey: lookupKey,
      label: input.label,
      context: input.context,
    },
    options.signal === undefined ? undefined : { signal: options.signal },
  );
  const brief = result.output.brief.trim();
  if (brief.length === 0) {
    // 网关只保证 min(1) 长度，全空白属于模型缺陷：如实报错，不把空简介塞给弹窗
    throw new Error('术语简介生成失败：模型返回了空简介（termKey=' + input.termKey + '）');
  }
  // 原始键与归一键都记住：直接问「LLM」和问「大语言模型」都能秒开同一份简介
  briefMemory.set(input.termKey, brief);
  briefMemory.set(lookupKey, brief);
  return { brief, cached: result.cacheHit };
}

/** 取内存里最近一次简介（未加载过返回 undefined）；用于 popover 秒开，避免重复请求。 */
export function peekTermBrief(termKey: string): string | undefined {
  const direct = briefMemory.get(termKey);
  if (direct !== undefined) return direct;
  const normalized = canonicalKeyIfExisting(termKey);
  return normalized === null ? undefined : briefMemory.get(normalized);
}

/**
 * 加载术语详细（T8，300–600 字 markdown）：装配成 NodeContent
 * （sources 补 verified:false；cachedAt 记为读取时刻 —— 网关缓存不返回原始写入时间）。
 */
export async function loadTermDetail(
  input: TermQueryInput,
  options: TermLookupOptions = {},
): Promise<NodeContent> {
  const gateway = options.gateway ?? llmGateway;
  const result = await gateway.run(
    'T8',
    {
      termKey: normalizeTermKey(input.termKey),
      label: input.label,
      context: input.context,
    },
    options.signal === undefined ? undefined : { signal: options.signal },
  );
  return {
    markdown: result.output.markdown,
    // 模型给的来源一律未核实（OUTLINE §5 / §8）
    sources: toContentSources(result.output.sources),
    confidence: result.output.confidence,
    cachedAt: Date.now(),
  };
}

/** 清空内存简介（导入 / 重置工作副本时复用；测试隔离也用它）。 */
export function clearTermBriefMemory(): void {
  briefMemory.clear();
}
