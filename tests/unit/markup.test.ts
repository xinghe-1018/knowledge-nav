import { describe, expect, it } from 'vitest';
import { extractMarkerKeys, splitMarkup, stripMarkup, stripDuplicateHeading, stripExampleSection, type MarkupSegment } from '@/services/markup';

/** 无损重建：所有片段的 raw 拼回去必须等于原文（渲染层不吞正文的硬约束）。 */
function rebuild(segments: MarkupSegment[]): string {
  return segments.map((segment) => segment.raw).join('');
}

describe('splitMarkup', () => {
  it('把正文切成 text / term / kw 片段并带上 key 与显示文本', () => {
    const text = '先看[[term:梯度下降|梯度下降]]再下钻[[kw:反向传播|反向传播]]。';
    const segments = splitMarkup(text);
    expect(segments.map((segment) => segment.type)).toEqual(['text', 'term', 'text', 'kw', 'text']);
    const term = segments[1];
    if (term === undefined || term.type === 'text') throw new Error('第 2 段应为 term');
    expect(term.key).toBe('梯度下降');
    expect(term.displayText).toBe('梯度下降');
    expect(term.raw).toBe('[[term:梯度下降|梯度下降]]');
  });

  it('往返拼接无损：合法与非法标记混排也一个字符不丢', () => {
    const text = 'A[[term:k1|甲]]B[[kw:k2|乙]]C[[term:|非法]]D[[bad:k3|丙]]E未闭合[[kw:k4|丁';
    expect(rebuild(splitMarkup(text))).toBe(text);
  });

  it('空字符串返回空数组', () => {
    expect(splitMarkup('')).toEqual([]);
  });

  it('非法标记整体退化为 text，不切碎、不丢字', () => {
    const illegal = [
      '[[term:|空键]]',
      '[[term:a b|键含空白]]',
      '[[note:k|未知类型]]',
      '[[term:k|]]',
      '[[term:k|跨\n行]]',
      '[[term:k]]',
      '[[term:k|未闭合',
    ];
    for (const text of illegal) {
      const segments = splitMarkup(text);
      expect(segments).toEqual([{ type: 'text', raw: text }]);
    }
  });

  it('显示文本可含空格与竖线，key 不可含空白（含空白的键退化为正文）', () => {
    const segments = splitMarkup('[[term:machine-learning|机器学习 ML|简称]]');
    const marker = segments[0];
    if (marker === undefined || marker.type === 'text') throw new Error('应为 term 片段');
    expect(marker.type).toBe('term');
    expect(marker.key).toBe('machine-learning');
    expect(marker.displayText).toBe('机器学习 ML|简称');

    const illegal = '[[term:machine learning|机器学习]]';
    expect(splitMarkup(illegal)).toEqual([{ type: 'text', raw: illegal }]);
  });
});

describe('extractMarkerKeys', () => {
  it('term / kw 分开提取，去重且保序', () => {
    const text = '[[kw:b|B]][[term:a|A]][[kw:b|B2]][[kw:c|C]][[term:d|D]][[term:a|A2]]';
    const keys = extractMarkerKeys(text);
    expect(keys.terms).toEqual(['a', 'd']);
    expect(keys.kws).toEqual(['b', 'c']);
  });

  it('没有标记时返回空数组', () => {
    expect(extractMarkerKeys('纯文本 [[term:k|未闭合')).toEqual({ terms: [], kws: [] });
  });
});

describe('stripMarkup', () => {
  it('去掉标记壳保留显示文本', () => {
    const text = '前[[kw:k1|显示甲]]中[[term:k2|显示乙]]后';
    expect(stripMarkup(text)).toBe('前显示甲中显示乙后');
  });

  it('非法标记原样保留（它本来就是正文）', () => {
    const text = '看[[term:|空键]]与[[kw:k|未闭合';
    expect(stripMarkup(text)).toBe(text);
  });
});

describe('stripDuplicateHeading', () => {
  it('去掉开头与页面标题同名的 markdown 标题（h1–h3）', () => {
    expect(stripDuplicateHeading('# 计算机\n\n正文', '计算机')).toBe('正文');
    expect(stripDuplicateHeading('## 计算机\n\n正文', '计算机')).toBe('正文');
    expect(stripDuplicateHeading('\n\n### 计算机\n正文', '计算机')).toBe('正文');
  });

  it('标题文本不同、不是标题行、或标题在正文中间时原样返回（一个字符都不改）', () => {
    const mid = '开头\n\n## 计算机\n正文';
    expect(stripDuplicateHeading('## 子概念\n\n正文', '计算机')).toBe('## 子概念\n\n正文');
    expect(stripDuplicateHeading('正文没有标题', '计算机')).toBe('正文没有标题');
    expect(stripDuplicateHeading(mid, '计算机')).toBe(mid);
    expect(stripDuplicateHeading('## **计算机**\n\n正文', '计算机')).toBe('正文');
    expect(stripDuplicateHeading('## 计算机\n\n正文', '   ')).toBe('## 计算机\n\n正文');
  });

  it('只删第一个同名标题，不误删正文里同名的小标题', () => {
    const text = '## 计算机\n\n### 计算机\n\n细节';
    expect(stripDuplicateHeading(text, '计算机')).toBe('### 计算机\n\n细节');
  });
});

describe('stripExampleSection（例子不重复）', () => {
  it('切掉正文里的「## 例子」整节，前后的章节原样保留', () => {
    const text = '## 关键机制\n\n先算梯度。\n\n## 例子\n\n用下山做类比：一步一步挪。\n\n## 常见误区\n\n以为步子越大越快。';
    const out = stripExampleSection(text);
    expect(out).not.toContain('下山做类比');
    expect(out).toContain('## 关键机制');
    expect(out).toContain('## 常见误区');
    expect(out).toContain('以为步子越大越快。');
  });

  it('「### 示例」下的子标题一并切掉，遇到同级或更高级标题才停', () => {
    const text = '## 机制\n\n正文。\n\n### 示例\n\n#### 场景一\n\n细节。\n\n### 边界\n\n保留我。';
    const out = stripExampleSection(text);
    expect(out).not.toContain('场景一');
    expect(out).not.toContain('细节。');
    expect(out).toContain('### 边界');
    expect(out).toContain('保留我。');
  });

  it('例子写在文末（后面没有标题）时整节删到结尾', () => {
    const text = '## 机制\n\n正文。\n\n## 举个例子\n\n手机输入法联想词。';
    expect(stripExampleSection(text)).toBe('## 机制\n\n正文。');
  });

  it('只按标题文本精确匹配：示例代码 / 反例分析等真实章节不动', () => {
    const text = '## 示例代码\n\nprint(1)\n\n## 反例分析\n\n某做法不成立。';
    expect(stripExampleSection(text)).toBe(text);
  });

  it('没有例子小节（或空正文）时原样返回，一个字符都不改', () => {
    const plain = '## 定义\n\n一句话。';
    expect(stripExampleSection(plain)).toBe(plain);
    expect(stripExampleSection('')).toBe('');
  });

  it('切完不留出多段空行', () => {
    const text = '## 机制\n\n正文。\n\n## 例子\n\n例子。\n\n## 下一步\n\n看这个。';
    expect(stripExampleSection(text)).toBe('## 机制\n\n正文。\n\n## 下一步\n\n看这个。');
  });
});
