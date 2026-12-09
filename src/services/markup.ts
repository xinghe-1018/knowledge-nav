/**
 * 内容标记语法（OUTLINE §7.3）——前端可点对象的唯一来源。
 *
 * 只有两种标记：
 * - `[[term:canonicalKey|显示文本]]` —— 术语：点击弹小窗简介（T7，不压栈）；
 * - `[[kw:canonicalKey|显示文本]]` —— 下钻关键词：点击压栈进内容页（T6）。
 *
 * 约定：
 * - key 不含 `]`、`|` 与空白（与 `canonicalKeyOf` 的输出一致）；
 * - 显示文本可含中文、空格与 `|`，但不得含 `]` 或换行（否则无法界定标记边界）；
 * - 非法/未闭合标记**整体退化为纯文本**，一个字符都不丢：
 *   `splitMarkup(text).map(s => s.raw).join('') === text` 恒成立（渲染层靠它保证不吞正文）；
 * - 本文件是纯函数、无 React/DOM 依赖，渲染层与内容护栏（contentGuard）共用。
 */

/** 标记种类：text 是普通正文，term/kw 是两种可点标记。 */
export type MarkupSegmentType = 'text' | 'term' | 'kw';

export interface MarkupTextSegment {
  type: 'text';
  /** 原样保留的正文片段。 */
  raw: string;
}

export interface MarkupMarkerSegment {
  type: 'term' | 'kw';
  /** 归一化概念键（不含 ] | 空白）。 */
  key: string;
  /** 展示用文本（可含中文）。 */
  displayText: string;
  /** 原始标记全文（含 `[[` / `]]`），用于无损重建。 */
  raw: string;
}

export type MarkupSegment = MarkupTextSegment | MarkupMarkerSegment;

/**
 * 合法标记的正则：
 * - 类型只认 term / kw；
 * - key 至少 1 字符且不含 `]`、`|`、空白；
 * - 必须有 `|` 与至少 1 个字符的显示文本，且显示文本不跨行、不含 `]`；
 * - 以 `]]` 闭合。
 * 不满足的一律不匹配 → 落在 text 片段里（退化，不丢字）。
 */
const MARKER_PATTERN = /\[\[(term|kw):([^\]|\s]+)\|([^\]\n]+?)\]\]/gu;

/**
 * 把正文切成 text / term / kw 片段（保序、无损）。
 * 未闭合、缺 `|`、key 含空白、显示文本为空等非法写法都退化为 text。
 */
export function splitMarkup(text: string): MarkupSegment[] {
  if (text.length === 0) return [];
  const segments: MarkupSegment[] = [];
  let cursor = 0;
  // matchAll 会克隆正则（不改 MARKER_PATTERN.lastIndex），可安全复用常量。
  for (const match of text.matchAll(MARKER_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) segments.push({ type: 'text', raw: text.slice(cursor, index) });
    segments.push({
      type: match[1] === 'term' ? 'term' : 'kw',
      key: match[2],
      displayText: match[3],
      raw: match[0],
    });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) segments.push({ type: 'text', raw: text.slice(cursor) });
  return segments;
}

/**
 * 提取正文里出现的标记键（去重、保序，term 与 kw 分开）。
 * 用于校验「标记键对应的概念是否真实存在」与视图栈的去重展示。
 */
export function extractMarkerKeys(text: string): { terms: string[]; kws: string[] } {
  const terms: string[] = [];
  const kws: string[] = [];
  const seen = new Set<string>();
  for (const segment of splitMarkup(text)) {
    if (segment.type === 'text') continue;
    if (seen.has(segment.key)) continue;
    seen.add(segment.key);
    if (segment.type === 'term') terms.push(segment.key);
    else kws.push(segment.key);
  }
  return { terms, kws };
}

/**
 * 去掉标记外壳、保留显示文本（自检/比对/纯文本导出用）。
 * 非法标记本就被当作正文，因此原样保留，不做二次清理。
 */
export function stripMarkup(text: string): string {
  return splitMarkup(text)
    .map((segment) => (segment.type === 'text' ? segment.raw : segment.displayText))
    .join('');
}

/**
 * 去掉正文开头与页面标题重复的 markdown 标题（`# 计算机` / `## 计算机`）。
 *
 * 页面本身已有 h1（节点 label / 术语 label），正文里再出现同名标题会读成重复。
 * 只处理「开头那一个」标题；文本不等于 title（含 `**` 加粗与首尾空白差异）时**原样返回**，
 * 一个字符都不改。正文其余部分（含其后的 markdown）不动。
 */
export function stripDuplicateHeading(markdown: string, title: string): string {
  const trimmedTitle = title.trim();
  if (trimmedTitle === '') return markdown;
  // 允许标题行前有空白行；标题层级限定 h1–h3（再深就不是「标题重复」而是正文结构了）
  const match = /^\s*#{1,3}[ \t]+([^\n]+?)[ \t]*(?:\n|$)/u.exec(markdown);
  if (match === null) return markdown;
  const headingText = match[1].replace(/\*\*/gu, '').trim();
  if (headingText !== trimmedTitle) return markdown;
  return markdown.slice(match[0].length).replace(/^\n+/u, '');
}

/** 「例子」小节的标题词（精确匹配，允许结尾冒号）；「示例代码」这类不算。 */
const EXAMPLE_HEADINGS = new Set(['例子', '示例', '举个例子', '举例', '实例', '案例', '例子与反例', '例子／反例', '示例与反例']);

/**
 * 去掉正文里模型自己写的「例子 / 示例」整节（OUTLINE §12.bw / 2026-12-09 用户反馈「例子重合」）。
 *
 * 辅助例子已经有独立的 `example` 字段与 `ExampleCallout` 卡片固定在正文最前；
 * 模型在 markdown 里再写一段「## 例子」就会在页面上出现两个例子。这里按标题层级切除整节：
 * 从命中的标题下一行起，直到遇到同级或更高级标题为止（子标题一并切掉）。
 * 不做任何「像例子就删」的语义判断，只按标题文本精确匹配。
 */
export function stripExampleSection(markdown: string): string {
  if (markdown === '') return markdown;
  const lines = markdown.split('\n');
  const kept: string[] = [];
  let skipping = false;
  let skipLevel = 0;
  for (const line of lines) {
    const heading = /^(#{1,6})[ \t]+(.+?)[ \t]*$/u.exec(line);
    if (heading !== null) {
      const level = heading[1].length;
      const text = heading[2].replace(/\*\*/gu, '').replace(/[：:]\s*$/u, '').trim();
      if (skipping) {
        if (level <= skipLevel) {
          skipping = false;
        } else {
          continue;
        }
      }
      if (EXAMPLE_HEADINGS.has(text)) {
        skipping = true;
        skipLevel = level;
        continue;
      }
    } else if (skipping) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/gu, '\n\n').replace(/^\n+/u, '').replace(/\n+$/u, '');
}
