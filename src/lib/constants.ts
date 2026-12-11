/** 应用版本：由 vite define 注入的 package.json.version（M8.3；以前写死 '0.1.0' 导致导出记录版本错误）。 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0 ? __APP_VERSION__ : '0.0.0-dev';

/**
 * promptVersion：prompt 修改时递增，用于内容缓存失效（OUTLINE §7.1）。M1：T1–T4 换成完整 prompt。
 * m10-1：M10.4 换一批给 T1 prompt 追加排除清单规则（8/9 条 + 第 4 条确认项），
 * 旧 prompt 缓存必须失效一次（预期代价，T1 便宜）。
 */
export const PROMPT_VERSION = 'm10-1';

/**
 * 「辅助理解的例子」契约版本（m07570 / 2026-12-09 用户反馈「这种完全不算是例子」）。
 * 存进每条 example.v：例子生成规则收紧后，旧例子（缺 v 或 v 偏低）会被当作过期，
 * 下次打开该节点时随正文一起重生成一次；正文本身不因这个版本号失效。
 */
export const EXAMPLE_VERSION = 2;

/** LLM 单次请求超时（OUTLINE §7.1）。 */
export const LLM_TIMEOUT_MS = 60_000;

/** 结构化输出修复重试次数上限（OUTLINE §7.1 / AGENTS.md 铁律 3）。 */
export const REPAIR_RETRY_LIMIT = 2;

/** 网络/5xx 重试次数上限（OUTLINE §7.1）。 */
export const TRANSPORT_RETRY_LIMIT = 2;

/** 指数退避基数（毫秒）。 */
export const RETRY_BASE_DELAY_MS = 250;

/**
 * 检查更新的请求超时（M8.3）。OUTLINE-NEXT §6 要求它做常量而不是设置项：
 * 设置页要精简，超时/节流这类技术参数不给用户调。
 */
export const UPDATE_CHECK_TIMEOUT_MS = 8_000;

/** 检查更新的节流窗口（10 分钟；GitHub 未认证限流 60 次/小时）。 */
export const UPDATE_CHECK_THROTTLE_MS = 10 * 60 * 1000;
