/**
 * 节点同一性：canonicalKey 归一化（OUTLINE §6.6）。
 * 规则：NFKC（全角转半角）→ 符号词化（+ → plus、# → sharp）→ 英文小写 → 去空白 → 去标点，中文原字保留。
 * 保守原则：这里只做确定性归一化，别名合并交给 T9 与用户手动确认。
 * 符号词化的原因：C++ / C# / C 是不同概念，若统一去标点会被并成一个键（C++ → '' → 'c'）。
 */
const SYMBOL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\+/gu, 'plus'],
  [/#/gu, 'sharp'],
];

export function normalizeLabel(label: string): string {
  let text = label.normalize('NFKC');
  for (const [pattern, replacement] of SYMBOL_WORDS) {
    text = text.replace(pattern, replacement);
  }
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * 归一化概念键；纯符号/空串用稳定哈希兜底。
 * 兜底格式刻意不含分隔符（key + hex），保证 canonicalKeyOf(key) === key 自幂等。
 */
export function canonicalKeyOf(label: string): string {
  const normalized = normalizeLabel(label);
  if (normalized.length > 0) return normalized;
  return `key${fnv1a(label.normalize('NFKC')).toString(16)}`;
}

/** 两个 label 是否归一到同一个概念键。 */
export function isSameCanonicalKey(a: string, b: string): boolean {
  return canonicalKeyOf(a) === canonicalKeyOf(b);
}

/** FNV-1a 32 位哈希，仅用于生成稳定短键（非安全用途）。 */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
