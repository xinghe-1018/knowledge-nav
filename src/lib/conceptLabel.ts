/**
 * 自述诊断里的 label 必须是一个能独立提问的知识点名称，不能把用户的整句自述当概念。
 *
 * 这里只做保守的「句子形状」拦截：不判断概念是否真实存在（那要靠原文引用和用户确认），
 * 只拦住明显的自述句、评价句和学习经历。宁可漏过模糊表达，也不要误删「比较文学」
 * 「自我效能」「过拟合」这类合法名称。
 */
const CONCEPT_LABEL_MAX_LENGTH = 36;

const SENTENCE_PUNCTUATION = /[，。！？；：\n\r]/u;

/** 以自述/转折/认知动词或程度评价开头，几乎一定是一句话而不是概念名。 */
const SELF_REPORT_OPENING = /^(?:我们?|你们?|本人|自己|大家|笔者|作者|这(?:是|个|些|种|样|里|时)|那(?:是|个|些|种|样)|此(?:是|时)|但(?:是)?|不过|而且|并且|因为|所以|如果|虽然|于是|另外|同时|总之|其实|反正|比如|例如|尤其|知道|了解|熟悉|掌握|明白|感觉|觉得|认为|以为|记得|忘了|没(?:有)?学|没(?:有)?看|没(?:有)?接触|看过|学过|做过|用过|调过|接触过|听说过|读过|试过|参加过|上过|刷过|背过|写过|跑过|练过|玩过)/u;

/** 自述经历、模糊程度、情绪评价通常出现在句中，而不是知识点名称里。 */
const SELF_REPORT_FRAGMENT = /(?:学过|看过|做过|用过|调过|接触过|听说过|读过|试过|参加过|上过|刷过|背过|写过|跑过|练过|玩过|搞混了?|混淆了|分不清|记不清|忘了|不懂|不会|不熟|不太会|不太懂|不太理解|不太明白|不理解|不明白|大概是|可能是|我觉得|我认为|我感觉|对我来说|对我而言|我的理解|我对.{1,16}的理解)/u;

/** 「能自己推导」「会独立证明」等能力描述是谓语，不是术语。 */
const ABILITY_PREDICATE = /(?:能|会)(?:自己|独立|熟练|大致|基本|轻松)?(?:推导|推|做|用|说|讲|写|算|理解|解释|解决|判断|区分|计算|证明)/u;

const DEGREE_PREDICATE = /(?:比较|很|非常|特别|挺|太|有点|有些|相当)(?:模糊|混淆|熟悉|陌生|熟|懂|会|难|简单|容易|复杂|乱|差|弱|强|好|少|多|吃力|困难)/u;
const FEELING_PREDICATE = /(?:理解|认识|看法|掌握|学习|记忆|印象|感觉).{0,4}(?:很|比较|不太|有点|挺|非常|特别|不|模糊|乱|混淆)/u;
const SENTENCE_PARTICLE_END = /[啊吧呢吗呀]$/u;

/** 返回这句话像不像一个独立知识点名称；false 的条目会在确认屏之前被丢弃并说明原因。 */
export function isLikelyConceptLabel(label: string): boolean {
  const text = label.trim().normalize('NFKC');
  if (text.length === 0 || text.length > CONCEPT_LABEL_MAX_LENGTH) return false;
  if (SENTENCE_PUNCTUATION.test(text)) return false;
  if (SELF_REPORT_OPENING.test(text)) return false;
  if (SELF_REPORT_FRAGMENT.test(text)) return false;
  if (ABILITY_PREDICATE.test(text)) return false;
  if (DEGREE_PREDICATE.test(text)) return false;
  if (FEELING_PREDICATE.test(text)) return false;
  if (SENTENCE_PARTICLE_END.test(text)) return false;
  return true;
}
