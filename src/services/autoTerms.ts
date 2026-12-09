/**
 * 显示期「自动术语」兜底（OUTLINE §12.ay，用户 m04749/m04751）。
 *
 * 真实模型（或 mock）写正文时经常忘记给专业词打 [[term:key|文本]] 标记，
 * 于是「马尔可夫决策过程（MDP）」这种词只能当纯文本看，点不开、没有解释。
 * 本模块在渲染前做一次确定性的轻量识别，把有把握的写法补成 [[term-auto:...]]：
 *
 *  1) 中文全称（英文缩写 / 英文全称，缩写）→ 只标中文全称，括号整段原样保留
 *  2) 英文缩写（中文全称）                 → 同样只标中文全称
 *  3) 独立的大写缩写 2–6 位                → 直接标缩写本身（MDP / LLM / API …）
 *
 * 只做「显示期」补丁，不写回 store、不进缓存、不改导出数据；解释仍由点击时的 T7 懒生成。
 * 不处理：代码块、行内代码、已有 [[...]] 标记、markdown 链接、裸 URL、小写英文单词。
 */

/** 安全键：与 §7.3 标记语法一致，key 不含 ] | 与空白。 */
function isSafeKey(value: string): boolean {
  return value.length > 0 && !/[\]|\s]/.test(value);
}

/** 生成一个 term-auto 标记；不安全时返回 null（调用方退回原文）。 */
function markerOf(label: string): string | null {
  return isSafeKey(label) ? '[[term-auto:' + label + '|' + label + ']]' : null;
}

const PLACEHOLDER_START = '\u0001';
const PLACEHOLDER_END = '\u0001';

/** 中文句子里常见的「连接/指代」字：中文没有词边界，用它们把术语前面多余的叙述切掉。 */
const STOP_CHARS = new Set('是的在用与和把被对从到为叫做种称谓即或及有由指称如像将则而并但这那其此该也就都还');
/** 允许出现在第 0 位的连接字（「在线学习」这类术语不能用『在』切）。 */
const LEAD_CUT = new Set('用把对和与是即或到从为被叫有由指称');

/**
 * 把「核心框架是马尔可夫决策过程」这类捕获裁成「马尔可夫决策过程」。
 * 中文没有空格分词，只能按连接字从后往前找一次；裁不出 ≥2 字就保留原样。
 */
function trimTerm(raw: string): string {
  const value = raw.trim();
  for (let i = value.length - 1; i > 0; i -= 1) {
    if (STOP_CHARS.has(value[i]!)) {
      const cut = value.slice(i + 1).trim();
      return cut.length >= 2 ? cut : value;
    }
  }
  if (value.length > 1 && LEAD_CUT.has(value[0]!)) {
    const cut = value.slice(1).trim();
    return cut.length >= 2 ? cut : value;
  }
  return value;
}

/** 英文缩写/英文全称：允许连字符与最多 4 个英文单词（Markov Decision Process）。 */
const ABBR = '[A-Za-z][A-Za-z0-9\\-]*(?:\\s+[A-Za-z][A-Za-z0-9\\-]*){0,3}';
/** 中文全称：2–20 字（含英文混写与间隔号）。 */
const CN = '[\\u4e00-\\u9fff][\\u4e00-\\u9fffA-Za-z0-9·\\-]{1,19}';
const CN_WITH_FULL_ABBR = new RegExp('(' + CN + ')\\s*[（(]\\s*(' + ABBR + ')\\s*[，,]\\s*([A-Z][A-Z0-9]{1,9})\\s*[）)]', 'g');
const CN_WITH_ABBR = new RegExp('(' + CN + ')\\s*[（(]\\s*(' + ABBR + ')\\s*[）)]', 'g');
const ABBR_WITH_CN = new RegExp('(' + ABBR + ')\\s*[（(]\\s*(' + CN + ')\\s*[）)]', 'g');
/** 独立缩写：2–6 位大写字母/数字，前后不能紧贴字母数字（避免把 URL / 变量名切碎）。 */
const STANDALONE_ABBR = /(^|[^A-Za-z0-9_\-/])([A-Z][A-Z0-9]{1,5})(?![A-Za-z0-9_\-/])/g;
/** 没配对的括号里只装英文（通常是缩写补充说明）：整体原样保留，不再单独标。 */
const LONE_PAREN_ABBR = /[（(]\s*[A-Za-z][A-Za-z0-9\- ]{0,39}[）)]/g;

/** 把 match 里的一段整体替换成新文本（保留前后文，例如「（MDP）」的括号）。 */
function replaceInside(match: string, part: string, replacement: string): string {
  const at = match.indexOf(part);
  if (at < 0) return match;
  return match.slice(0, at) + replacement + match.slice(at + part.length);
}

function markSegment(segment: string): string {
  const kept: string[] = [];
  const protect = (value: string): string => {
    kept.push(value);
    return PLACEHOLDER_START + String(kept.length - 1) + PLACEHOLDER_END;
  };

  let text = segment;
  // 已有标记、markdown 链接、裸 URL 原样保留（先占位，最后还原）
  text = text.replace(/\[\[[^\]]*\]\]/g, protect);
  text = text.replace(/\[[^\]]*\]\([^)\s]*\)/g, protect);
  text = text.replace(/https?:\/\/[^\s)）]+/g, protect);

  // 1) 中文全称（English Full Name，ABBR）：标中文全称，括号整段保护
  text = text.replace(CN_WITH_FULL_ABBR, (match: string, cn: string) => {
    const label = trimTerm(cn);
    const marker = markerOf(label);
    if (!marker) return match;
    const before = cn.slice(0, cn.indexOf(label));
    return protect(before + marker) + protect(match.slice(cn.length));
  });
  // 2) 中文全称（ABBR）：标中文全称，括号整段保护，避免再把缩写单独标一遍
  text = text.replace(CN_WITH_ABBR, (match: string, cn: string) => {
    const label = trimTerm(cn);
    const marker = markerOf(label);
    if (!marker) return match;
    const before = cn.slice(0, cn.indexOf(label));
    return protect(before + marker) + protect(match.slice(cn.length));
  });
  // 3) ABBR（中文全称）：标中文全称
  text = text.replace(ABBR_WITH_CN, (match: string, _abbr: string, cn: string) => {
    const label = trimTerm(cn);
    const marker = markerOf(label);
    if (!marker) return match;
    return protect(replaceInside(match, cn, marker));
  });
  // 4) 没配对的括号缩写保持原样（也保证对已处理文本再跑一次不会重复标）
  text = text.replace(LONE_PAREN_ABBR, protect);
  // 5) 独立缩写
  text = text.replace(STANDALONE_ABBR, (match: string, prefix: string, abbr: string) => {
    const marker = markerOf(abbr);
    if (!marker) return match;
    return prefix + protect(marker);
  });

  return text.replace(/\u0001(\d+)\u0001/g, (_m: string, index: string) => kept[Number(index)] ?? '');
}

/**
 * 给 markdown 正文补自动术语标记。纯函数、确定性；代码段与已有标记不动。
 * 代码围栏/行内代码用 \x60 拼正则，避免源码里出现反引号造成阅读干扰。
 */
export function autoMarkTerms(markdown: string): string {
  if (!markdown) return markdown;
  const parts = markdown.split(CODE_SPLIT);
  return parts.map((part, index) => (index % 2 === 1 ? part : markSegment(part))).join('');
}

/** 代码围栏或行内代码：split 后奇数下标的元素原样返回。 */
const CODE_SPLIT = /(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60)/;
