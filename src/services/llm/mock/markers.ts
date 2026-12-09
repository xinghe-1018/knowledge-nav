/**
 * mock 内容识别（2026-12-08 用户反馈：关掉 mock 后仍看到 mock 专有文案）。
 *
 * 背景：mock 时期的正文/题目会持久化在节点与会话里；只靠新增的 `mock: true` 标记
 * 无法覆盖「加标记之前就已经落库」的历史数据，所以再补一层按文案指纹识别。
 * 指纹只认 mock fixtures 里写死的中文标记，真模型输出不会包含这些串。
 */

/** mock fixtures 里出现的文案指纹。 */
const MOCK_TEXT_PATTERNS: RegExp[] = [
  /演示关卡（mock）/,
  /示例题（mock）/,
  /示例判分（mock）/,
  /（mock 来源/,
  /（mock 列表）/,
];

/** 任一文本命中 mock 指纹即返回 true；非字符串一律跳过。 */
export function looksLikeMockText(...texts: unknown[]): boolean {
  for (const text of texts) {
    if (typeof text !== 'string' || text.length === 0) continue;
    if (MOCK_TEXT_PATTERNS.some((re) => re.test(text))) return true;
  }
  return false;
}
