/**
 * 引文校验（OUTLINE §7.2 T2）：模型给的 quote 必须是自述原文的子串。
 *
 * 为什么允许「忽略空白后包含」：模型常把用户原文的空格/换行吃掉或补上，
 * 视觉上完全一致，硬性 includes 会误杀真证据。除空白外不允许任何改写。
 */
export function isQuoteFromRawText(quote: string, rawText: string): boolean {
  const trimmed = quote.trim();
  if (trimmed.length === 0) return false;
  if (rawText.includes(trimmed)) return true;
  return stripWhitespace(rawText).includes(stripWhitespace(trimmed));
}

export function stripWhitespace(text: string): string {
  return text.replace(/\s+/gu, '');
}
