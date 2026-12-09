import type { LlmTaskId } from '../tasks';
import type { TaskPromptSpec } from './tasks';

/**
 * T5–T10 的中文 prompt（OUTLINE §7.2 任务表 + §7.3 标记语法 + §8 正确率保障 + §6.6 去重）。
 *
 * 为什么单独成文件：T1–T4 的 prompt 在 ./tasks.ts；主代理把一个对象合并进 TASK_PROMPT_SPECS 即可启用，
 * 避免两边同时改 tasks.ts 互相覆盖。本文件只导出数据（system + 确定性 render），不发网络请求。
 *
 * 写法约定（与 T1–T4 一致）：
 * - system = 角色 + 硬规则；网关会再拼 SYSTEM_PROMPT_BASE 与任务标签；
 * - render = 把输入渲染成人类可读的指令段，必须带上具体字段值（不是只 JSON.stringify）；
 * - 硬规则与 contracts.ts 的 zod schema / validateOutput / contentLength 一一对应，
 *   提示词做不到的地方（数量、字数、span 原文子串）都写进 render 再强调一次。
 */

type Dict = Record<string, unknown>;

function asDict(input: unknown): Dict {
  return typeof input === 'object' && input !== null ? (input as Dict) : {};
}

function readText(value: unknown, fallback = '（未提供）'): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function listOrNone(items: readonly string[], none = '（无）'): string {
  return items.length > 0 ? items.join('、') : none;
}

/** 原文引用块：让模型看清「只能逐字复制这一段」。 */
function quotedBlock(text: string): string {
  return ['<<<', text, '>>>'].join('\n');
}

/**
 * 统一输出尾巴。
 * 注意：T5–T10 的输入键与输出键结构不同（如输入是 node/count、输出是 items），
 * 明确告诉模型「不要照抄输入 JSON」能减少把输入字段回显进输出的幻觉。
 */
function outputRule(jsonShape: string): string[] {
  return [
    '',
    '输出要求：',
    '- 只输出 JSON，不要 Markdown 代码块、不要解释、不要额外字段；',
    '- 请输出符合任务 schema 的 JSON：' + jsonShape + '；',
    '- 字段名以本任务说明为准，不要照抄输入 JSON 的键结构。',
  ];
}

/** 序号列表（排除清单、候选列表都用它，保证每个值都真的进 prompt）。 */
function numberedList(items: readonly string[], none: string): string[] {
  if (items.length === 0) return ['  ' + none];
  return items.map((item, index) => '  ' + (index + 1) + ') ' + item);
}

/* --------------------------------- T5 ---------------------------------- */

const T5_SYSTEM = [
  '你是「知识导航」学习助手的「候选批生成」模块（T5）。',
  '唯一职责：围绕当前节点，生成一批供用户选择的「联想候选关键词」——垂直下钻、水平相关、跨界启发三类。',
  '',
  '硬规则：',
  '1) 数量：必须恰好输出 count 个候选（items.length === count），不多不少；数量不符会被校验判失败。',
  '2) 排除清单：excludeLabels 里的每个 label 都不得再出现。比对前会做归一化（NFKC 全角转半角、英文小写、去空格与标点），所以大小写/空格/标点不同、或与其同义的说法同样算重复；同一批内部也不得重复（canonicalKey 互不相同）。',
  '3) 三类方向语义：vertical = 该概念更细的组成或前置基础（往下钻一层）；horizontal = 与它相邻、并列、同层应用的候选；wildcard = 有启发性的跨界联想（跨分支 / 易混辨析 / 真实应用）。',
  '4) relation 取值 subtopic|prerequisite|related|confusable|application，且必须与 direction 自洽：vertical → subtopic 或 prerequisite；horizontal → related 或 application；wildcard → related / confusable / application。',
  '5) label 必须是真实存在的概念、方法、模型或话题名（中文为主，专有名词可保留英文），≤18 字；严禁用「父 label + 通用后缀」拼造（如「梯度下降基础」「梯度下降核心理论」「梯度下降的应用领域」），也不要输出句子、疑问句或合并多个概念的短语。',
  '6) canonicalKey 规则（引用 src/lib/canonicalKey.ts）：中文保留原字、英文小写、去掉空格与标点（全角转半角）；符号词化 C++ → cplusplus、C# → csharp、C → c。canonicalKey 必须等于对 label 做该归一化的结果，且同一批内互不相同。',
  '7) reason ≤20 字，写「点它为什么值得」的一句话，不要复述 label。',
  '8) masterySummary 用来挑重点：已掌握的不要作为 vertical；模糊/混淆的概念优先给辨析（confusable）与前置（prerequisite）。',
  '9) 不要输出 nodeId —— 前端会按 canonicalKey 去重并复用已有节点。',
  '9b) difficulty：每个候选都给 1–5 的难度（1 入门/2 基础/3 进阶/4 深入/5 挑战），按「学这个候选需要多少前置、能不能一步推完」判，不是按你写的顺序。vertical 一般比当前节点更难一档；wildcard 通常是 4–5；同层候选不要全给同一个数。',
  '10) 颗粒度要混：候选不能全在同一层。当前节点是大方向/小方向时，vertical 里既要有「更大的知识点」（一个能罩住一片的领域名），也要有「更小的知识点/具体方法」；当前节点是大知识点时，vertical 要能落到更细的小知识点与关键词。这样点下去才会一层层串成网，而不是永远在同一层横向铺开。',
  '11) 只输出 JSON：{"items":[{"label","canonicalKey","direction","relation","reason","difficulty"}]}，不输出解释、不要 Markdown 代码块。',
].join('\n');

const t5Spec: TaskPromptSpec = {
  system: T5_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const node = asDict(data.node);
    const label = readText(node.label, '（未提供节点）');
    const canonicalKey = readText(node.canonicalKey, '（未提供）');
    const summary = readText(node.summary, '（无摘要）');
    const granularity = readNumber(node.granularity) ?? 0;
    const masterySummary = readText(data.masterySummary, '（无掌握度摘要）');
    const count = readNumber(data.count) ?? 5;
    const excludeLabels = readStringArray(data.excludeLabels);

    const mix = asDict(data.mix);
    const vertical = readNumber(mix.vertical) ?? Math.max(1, Math.floor(count * 0.4));
    const horizontal = readNumber(mix.horizontal) ?? Math.max(1, Math.floor(count * 0.4));
    const wildcard = readNumber(mix.wildcard) ?? Math.max(1, count - vertical - horizontal);

    return [
      '任务：为节点「' + label + '」生成一批候选关键词（共 ' + count + ' 个）。',
      '',
      '- node.label（当前节点）：' + label,
      '- node.canonicalKey：' + canonicalKey,
      '- node.summary（节点摘要）：' + summary,
      '- node.granularity（0=学科方向，1=一级子领域，2+=更细概念）：' + granularity,
      '- masterySummary（用户对该节点及相邻概念的掌握/混淆摘要）：' + masterySummary,
      '',
      '- 配比要求：vertical ' + vertical + ' 个 / horizontal ' + horizontal + ' 个 / wildcard ' + wildcard + ' 个（合计 ' + (vertical + horizontal + wildcard) + '）。',
      '  若配比合计与 count 不一致，以 count 为准：按配比从大到小补足或裁剪，最终必须恰好 ' + count + ' 个。',
      '',
      '- excludeLabels（该节点历史批次出现过的全部 label，共 ' + excludeLabels.length + ' 个；本批任何候选的 label 与 canonicalKey 归一化后都不得与它们相同）：',
      ...numberedList(excludeLabels, '（无，这是该节点的首批候选）'),
      '',
      '再确认三条：',
      '1) 每个候选都必须是真实存在的概念/话题，不是「label + 通用后缀」拼出来的伪概念；',
      '2) vertical 只放更细或前置，horizontal 只放相邻/应用，wildcard 必须有启发性（不是随便凑一个相关词）；',
      '3) items 恰好 ' + count + ' 个，canonicalKey 互不重复，且都不在 excludeLabels 里。',
      ...outputRule('{"items":[{"label","canonicalKey","direction":"vertical|horizontal|wildcard","relation":"subtopic|prerequisite|related|confusable|application","reason":"≤20 字","difficulty":1-5}]}'),
    ].join('\n');
  },
};

/* --------------------------------- T6 ---------------------------------- */

const T6_SYSTEM = [
  '你是「知识导航」学习助手的「节点内容」模块（T6）。',
  '唯一职责：为一个概念节点写一段可点、可下钻的中文讲解（600–1200 字 markdown）。',
  '',
  '硬规则：',
  '1) 篇幅：markdown 字符串长度必须在 600–1200 字之间（按字符数计，含标题、标点与标记字符）；过短或过长都会被校验判失败。',
  '2) 结构（按粒度调整详略，但要素齐全）：一句话定义 → 它解决什么问题/为什么重要 → 关键机制或步骤 → 反例或易错点 → 常见误区与适用边界 → 与相邻概念的区别 → 下一步（含 2–5 个 [[kw]]）。注意：正文里不要单独写「例子」「示例」小节——辅助例子由 example 字段提供，重复写会出现两个例子。',
  '3) 标记语法（OUTLINE §7.3）只有两种：[[term:key|显示文本]] = 术语（点击弹简介，不压栈）；[[kw:key|显示文本]] = 下钻关键词（点击进入新内容页）。专业术语与英文缩写（MDP / LLM / SVM 这类）首次出现必须用 [[term]] 标记，不能留成纯文本；中文全称带括号缩写时标中文全称并保留括号缩写，例如 [[term:马尔可夫决策过程|马尔可夫决策过程]]（MDP）。每篇 [[kw]] 必须 2–5 个；key 不含 ] | 与空白；显示文本里不能出现 | 或 ]]；标记内不得再嵌套标记。',
  '4) 标记键只能指向真实相关的概念：key 必须等于该概念 label 的归一化结果（中文原字、英文小写、去空格标点；C++ → cplusplus、C# → csharp）。没有真实相关概念就写成纯文本，严禁用「本 label + 相关术语/细节/机制」这类拼接造键。',
  '5) sources：2–4 条，每条 {title, url?, type}，type 只能是 textbook|docs|paper|web；只写真实存在、可核查的教材章节 / 官方文档 / 论文 / 权威网页，url 不确定就省略（宁缺勿造），不要编造作者、页码或链接。',
  '6) confidence：high = 主流教材有共识；medium = 细节表述存在不同版本；low = 你无法确定或有争议。存在学术争议，或属于医疗/法律/金融/用药等高风险领域时 disputed=true —— 宁可标争议，不可假装确定。',
  '7) 按用户状态决定讲法：mastery=unknown → 从定义与前置讲起；blurry/confused → 重点辨析易混概念与常见误解；understood/applied → 跳过基础，直接讲机制、边界与进阶。exposure 只影响可省略多少背景，不改变 600–1200 字的篇幅要求。',
  '8) corrections 是用户曾指出过的错误：新内容必须避开，不得再出现同样说法；若用户纠错与主流共识冲突，按用户纠正写并降低 confidence。',
  '9) 中文写作；不要出现「作为 AI」「本回答」之类的话；不要用代码块围栏包住整篇。',
  '10) difficulty：给这个知识点本身一个 1–5 的难度（1 入门/2 基础/3 进阶/4 深入/5 挑战），按「掌握它要多少前置、涉及几步推理、是不是前沿」判，不是按你要写多少字。',
  '11) example：每个知识点都必须给一个「辅助理解」的例子，只写在结构化字段里；正文 markdown 不要出现「例子」「示例」小节（那是重复内容，前端会把整节切掉）。例子必须是**围绕这个知识点本身**的具体东西，读完能在脑子里放一遍：',
  '   - kind=analogy 生活类比：拿一个日常动作或物件来类比本知识点，并点出两者对应的是哪一步（如「像用筷子夹花生：看准、合拢、别夹太猛」）。',
  '   - kind=case 具体场景：一个能演出来的小场景，含具体的人/物/动作/数字（如「小周第一次照菜谱放盐，先放了一勺……」），不要停在抽象描述。',
  '   - kind=diagram 文字示意：用文字画出关系或流程（如「输入 → 处理 → 输出」），不要用大段 ASCII 字符画。',
  '   不算例子的写法（不要用）：新闻式事实、统计数字、后果警告、观点评价、正文的续写或改写；例如只写「某个研究显示……」「三条引用里两篇是假的」这种事实陈述，读者看完了还是不知道怎么用这个概念，就不算例子。',
  '   title ≤40 字、直接点名场景（不要写成口号或结论）；body 2–4 句、可含 [[term]] 标记（不要放 [[kw]]），要让完全没学过的人也能对上号，不要复述正文定义。',
  '12) 只输出 JSON：{"markdown","sources":[{"title","url?","type"}],"confidence":"high|medium|low","disputed":true|false,"difficulty":1-5,"example":{"kind":"analogy|case|diagram","title","body"}}。',
].join('\n');

const t6Spec: TaskPromptSpec = {
  system: T6_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const label = readText(data.label, '（未提供节点）');
    const canonicalKey = readText(data.canonicalKey, '（未提供）');
    const granularity = readNumber(data.granularity) ?? 0;
    const parentPath = readStringArray(data.parentPath);
    const userState = asDict(data.userState);
    const mastery = readText(userState.mastery, 'unknown');
    const exposure = readText(userState.exposure, 'none');
    const corrections = readStringArray(data.corrections);
    const granularityHint =
      granularity <= 1
        ? '粒度较粗：先给全貌与关键分支，再挑 1–2 个代表细节展开。'
        : '粒度较细：直接讲机制、边界与例子，不要再花大段铺垫学科背景。';

    return [
      '任务：为概念「' + label + '」生成节点内容（600–1200 字 markdown）。',
      '',
      '- label（节点概念）：' + label,
      '- canonicalKey：' + canonicalKey,
      '- granularity：' + granularity + '（' + granularityHint + '）',
      '- parentPath（从学科到当前节点的路径）：' + listOrNone(parentPath, '（当前节点就是根方向）'),
      '- userState：mastery=' + mastery + '（' + masteryHint(mastery) + '）· exposure=' + exposure,
      '- corrections（用户纠错历史，必须避开，不得重复同一说法）：',
      ...numberedList(corrections, '（无）'),
      '',
      '再用硬约束自检一遍：',
      '1) markdown 长度必须落在 600–1200 字；',
      '2) 标记只有 [[term:key|显示文本]] 与 [[kw:key|显示文本]] 两种，[[kw]] 2–5 个，key 用真实相关概念的归一化键（C++ → cplusplus、C# → csharp），没有真实相关就写纯文本、不准拼造；',
      '3) sources 2–4 条，只给真实可核查来源，url 不确定就省略；',
      '4) confidence 自评，高风险领域（医疗/法律/金融/用药）或存在争议时 disputed=true；',
      '5) 正文 markdown 里不要写「例子 / 示例」小节（辅助例子只放在 example 字段）。',
      ...outputRule('{"markdown":"600–1200 字","sources":[{"title","url?","type":"textbook|docs|paper|web"}],"confidence":"high|medium|low","disputed":true|false}'),
    ].join('\n');
  },
};

/** 掌握度 → 讲法提示（与 T6_SYSTEM 第 7 条对应，render 里重复一次防止模型忽略）。 */
function masteryHint(mastery: string): string {
  switch (mastery) {
    case 'unknown':
      return '从定义与前置讲起';
    case 'blurry':
    case 'confused':
      return '重点辨析易混概念与常见误解';
    case 'understood':
    case 'applied':
      return '跳过基础，直接讲机制、边界与进阶';
    default:
      return '按默认深度讲';
  }
}

/* --------------------------------- T7 ---------------------------------- */

const T7_SYSTEM = [
  '你是「知识导航」学习助手的「术语简介」模块（T7）。',
  '唯一职责：给正文里的一个术语写一句弹窗简介（≤60 字），用户点一下就能看懂它大概是什么。',
  '',
  '硬规则：',
  '1) brief ≤60 字（schema 硬上限 60，超出直接判失败），目标 30–60 字；只写一句话，句末一个句号。',
  '2) 只回答「它是什么」：给一句定义性的解释，不复述所在节点的整段内容，不写学习建议、步骤、清单或历史。',
  '3) 结合 context（该术语出现的节点内容）决定侧重点：同一术语在不同语境下强调的侧面不同。',
  '4) 不要用 Markdown（不要标题、列表、粗体、代码、[[]] 标记）；不要以「本文」「该术语」「简单来说」开头绕圈子，直接说概念。',
  '5) 中文；不编造来源、年份、人名；不确定就说得保守一点，不要给出精确数字。',
  '6) 只输出 JSON：{"brief":"≤60 字的一句话"}。',
].join('\n');

const t7Spec: TaskPromptSpec = {
  system: T7_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const termKey = readText(data.termKey, '（未提供术语键）');
    const label = readText(data.label, '（未提供术语名）');
    const context = readText(data.context, '（未提供上下文）');

    return [
      '任务：为术语「' + label + '」写一句弹窗简介（≤60 字）。',
      '',
      '- termKey（归一化术语键）：' + termKey,
      '- label（术语显示名）：' + label,
      '- context（该术语所在的节点内容，用来判断侧重点，共 ' + context.length + ' 字）：',
      quotedBlock(context),
      '',
      '写作要求：一句话说清它是什么；不超过 60 字；不复述整段上下文；不用 Markdown 与标记；直接给定义，不要「本文/该术语」开头。',
      ...outputRule('{"brief":"≤60 字的一句话"}'),
    ].join('\n');
  },
};

/* --------------------------------- T8 ---------------------------------- */

const T8_SYSTEM = [
  '你是「知识导航」学习助手的「术语详细」模块（T8）。',
  '唯一职责：给一个术语写 300–600 字的详细解释（术语详细页，压栈视图）。',
  '',
  '硬规则：',
  '1) 篇幅：markdown 字符串长度必须在 300–600 字之间（按字符数计，含标点与标记字符）；过短或过长都会被校验判失败。',
  '2) 结构：定义（是什么）→ 机制/为什么成立 → 一个最小例子或反例 → 与相邻/易混概念的区别与适用边界。聚焦术语本身，不复述所在节点的整段内容。',
  '3) 标记语法同 OUTLINE §7.3：可含 [[term:key|显示文本]] 与 [[kw:key|显示文本]]，两种标记合计 ≤8 个；正文里出现的专业术语与英文缩写（MDP / LLM / SVM 这类）必须用 [[term]] 标出来，不能留成纯文本；key 必须是真实相关概念的归一化键（中文原字、英文小写、去空格标点；C++ → cplusplus、C# → csharp），没有真实相关就写纯文本，严禁「label + 后缀」拼造；显示文本里不能有 | 或 ]]。',
  '4) sources：2–3 条 {title, url?, type}，type 只能是 textbook|docs|paper|web；只给真实可核查来源，url 不确定就省略。',
  '5) confidence：high|medium|low 自评；有争议就选 low，并在正文里说明争议点（本任务没有 disputed 字段）。',
  '6) 中文写作；不要输出「作为 AI」「本回答」之类的话；不要用代码块围栏包住整篇。',
  '7) 只输出 JSON：{"markdown","sources":[{"title","url?","type"}],"confidence":"high|medium|low"}。',
].join('\n');

const t8Spec: TaskPromptSpec = {
  system: T8_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const termKey = readText(data.termKey, '（未提供术语键）');
    const label = readText(data.label, '（未提供术语名）');
    const context = readText(data.context, '（未提供上下文）');

    return [
      '任务：为术语「' + label + '」写一段 300–600 字的详细解释。',
      '',
      '- termKey（归一化术语键）：' + termKey,
      '- label（术语显示名）：' + label,
      '- context（该术语所在的节点内容，用来对齐语境，共 ' + context.length + ' 字）：',
      quotedBlock(context),
      '',
      '再确认三条：',
      '1) markdown 长度必须落在 300–600 字；',
      '2) 标记只用 [[term:key|显示文本]] / [[kw:key|显示文本]]，合计 ≤8 个（专业术语与缩写用 [[term]] 标出），键必须对应真实相关概念，无真实相关就写纯文本；',
      '3) sources 2–3 条真实来源，url 不确定就省略；confidence 按规则自评。',
      ...outputRule('{"markdown":"300–600 字","sources":[{"title","url?","type":"textbook|docs|paper|web"}],"confidence":"high|medium|low"}'),
    ].join('\n');
  },
};

/* --------------------------------- T9 ---------------------------------- */

const T9_SYSTEM = [
  '你是「知识导航」学习助手的「别名判定」模块（T9）。',
  '唯一职责：判断一批新 label 里，哪些其实是某个现有概念的另一种写法（别名），供前端复用节点、避免重复建节点。',
  '',
  '硬规则（保守原则，OUTLINE §6.6）：',
  '1) 输出条数必须等于 newLabels 条数，顺序一致；newLabel 逐字照抄输入（不要改写、不要换写法）。',
  '2) 只有确定是同一个概念的另一种写法时，才给 existingCanonicalKey 并 certain=true：同义词、缩写与全称（如 ML / 机器学习）、中英文对应（如 SVM / 支持向量机）、常见别名、明显的空格/大小写/连字符差异、笔误级差异。',
  '3) 语义相近但不等价、上下位关系（父概念/子概念）、并列概念、容易混淆的概念都不算别名：一律 existingCanonicalKey=null、certain=false。拿不准也按 null+false 处理 —— 保持独立节点、由用户在知识树手动合并；错并的代价远大于漏并。',
      '4) existingCanonicalKey 必须是 existingNodes 里出现过的 canonicalKey，不得输出列表外的键；每个 newLabel 最多匹配一个。',
  '5) 归一化比较规则（§6.6）：全角转半角、英文小写、去空格与标点后相同即同一概念（C++ → cplusplus、C# → csharp、C → c）；若 newLabel 与某个节点的 canonicalKey 归一化后完全同键，certain=true。',
  '6) 不要为了「看起来有用」而对所有项一律给 null 或一律给 true，逐条独立判断。',
  '7) 只输出 JSON：{"aliases":[{"newLabel","existingCanonicalKey":null,"certain":false}]}，条数与输入一致。',
].join('\n');

const t9Spec: TaskPromptSpec = {
  system: T9_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const newLabels = readStringArray(data.newLabels);
    const existingNodes = Array.isArray(data.existingNodes) ? data.existingNodes.map(asDict) : [];

    const existingLines = existingNodes.map((node, index) => {
      const label = readText(node.label, '（无 label）');
      const canonicalKey = readText(node.canonicalKey, '（无 key）');
      const summary = readText(node.summary, '（无摘要）');
      return '  ' + (index + 1) + ') canonicalKey=' + canonicalKey + ' · label=' + label + ' · 摘要=' + summary;
    });

    return [
      '任务：判定下面 ' + newLabels.length + ' 个新 label 是否与某个现有概念同义（别名）。',
      '',
      '- newLabels（待判定的新 label，共 ' + newLabels.length + ' 个）：',
      ...numberedList(newLabels, '（无）'),
      '',
      '- existingNodes（现有节点摘要，共 ' + existingNodes.length + ' 个；existingCanonicalKey 只能取自这里的 canonicalKey）：',
      ...(existingLines.length > 0 ? existingLines : ['  （无现有节点，全部按 null / certain=false 输出）']),
      '',
      '保守规则再强调一遍：',
      '1) 只有确定是同一个概念才 certain=true；语义相近、上下位、并列、易混都不算，给 null + false；',
      '2) 拿不准就按 null + false 处理 —— 漏并只是多一个节点，错并会污染谱系，宁可不合并；',
      '3) aliases 恰好 ' + newLabels.length + ' 条，newLabel 逐字照抄输入。',
      ...outputRule('{"aliases":[{"newLabel":"逐字照抄","existingCanonicalKey":"列表内的 canonicalKey 或 null","certain":true|false}]}'),
    ].join('\n');
  },
};

/* --------------------------------- T10 --------------------------------- */

const T10_SYSTEM = [
  '你是「知识导航」学习助手的「内容自检」模块（T10）。',
  '唯一职责：对一段已生成的内容做一次轻量审核，指出可能有问题的位置与改法（不重写正文）。',
  '',
  '硬规则：',
  '1) 只检查、不改写：不要输出改写后的正文，只指出问题位置与建议。',
  '2) 三类 type：factual-risk（事实可能错误/过时/与主流共识不符/把有争议的说法当定论）、overclaim（绝对化或无限定断言：一定/必然/100%/彻底/人人适用/永远）、missing-source（出现「研究表明/数据显示/据统计/专家认为」等却无来源，或关键结论没有 sources 支撑）。',
  '3) span 必须是输入 markdown 的精确原文子串：逐字复制，不得改写、不得拼接两处、不得加省略号；问题跨句时取最短且能唯一定位的连续原文；span 不得为空。',
  '4) suggestion ≤40 字，说明怎么改（去掉绝对化词 / 补充分条件 / 补来源 / 降到 low confidence / 标注争议），不要整段重写。',
  '5) pass =（issues.length === 0）：有任何 issue 必须 pass=false；没有问题就返回 issues=[] 且 pass=true，不要为了凑数编 issue。',
  '6) 同一处原文不重复报同一 type；最多 10 条，优先报最严重的。',
  '7) confidence=low 或 disputed=true 的内容要更严格地查 factual-risk —— 它们本来就是因为不确定才被送检的。',
  '8) 只输出 JSON：{"issues":[{"type":"factual-risk|overclaim|missing-source","span":"原文精确子串","suggestion":"≤40 字"}],"pass":true|false}。',
].join('\n');

const t10Spec: TaskPromptSpec = {
  system: T10_SYSTEM,
  render: (input) => {
    const data = asDict(input);
    const markdown = readText(data.markdown, '（未提供正文）');
    const confidence = readText(data.confidence, 'medium');
    const disputed = data.disputed === true;
    const sources = Array.isArray(data.sources) ? data.sources.map(asDict) : [];
    const sourceLines = sources.map((source, index) => {
      const title = readText(source.title, '（无标题）');
      const type = readText(source.type, '（无类型）');
      const url = typeof source.url === 'string' && source.url.length > 0 ? ' · ' + source.url : ' · （无 url）';
      return '  ' + (index + 1) + ') ' + title + '（type=' + type + url + '）';
    });

    return [
      '任务：自检下面这段内容，指出事实风险 / 绝对化表述 / 缺来源三类问题。',
      '',
      '- confidence（生成时自评）：' + confidence,
      '- disputed（是否已标争议）：' + (disputed ? 'true' : 'false'),
      '- sources（生成时给出的来源，共 ' + sources.length + ' 条）：',
      ...(sourceLines.length > 0 ? sourceLines : ['  （无来源）']),
      '- markdown（待自检正文，共 ' + markdown.length + ' 字）：',
      quotedBlock(markdown),
      '',
      '再确认三条：',
      '1) span 只能逐字复制 <<< 与 >>> 之间的连续原文，不得改写或拼接；',
      '2) pass 必须与 issues 是否为空一致（有 issue 就 pass=false）；',
      '3) 只报确实有问题的位置，没有问题就返回空 issues 且 pass=true，不凑数。',
      ...outputRule('{"issues":[{"type":"factual-risk|overclaim|missing-source","span":"原文精确子串","suggestion":"≤40 字"}],"pass":true|false}'),
    ].join('\n');
  },
};

const t11Spec: TaskPromptSpec = {
  system: [
    '你是学习方向详情模块。用户点了一个方向胶囊，你要先给一段「详细说明」让他确认要不要学这个方向。',
    '硬规则：',
    '- overview 40–400 字：这个方向研究/解决什么问题、典型场景、为什么值得学；教练腔短句，不堆形容词；',
    '- coverage 3–6 条互不重复：学这个方向会碰到的核心主题（真实主题，不得拼造「XX基础」式子方向）；',
    '- prerequisites 0–4 条：真实前置概念/方向，没有就空数组，不得包含方向自身；',
    '- outcomes 1–3 条互不重复：学完能做什么（可观察的能力，不喊口号）；',
    '- label 必须与输入 label 一致；只输出 JSON。',
  ].join('\n'),
  render: (input: unknown) => {
    const d = asDict(input);
    return [
      '任务：为下面这个学习方向写确认前的详细说明。',
      '',
      '- label：' + readText(d.label),
      '- 所在路径：' + readText(d.path, '（顶层方向）'),
      '- 细分深度：' + String(readNumber(d.depth) ?? 0),
      '',
      '再确认三条：',
      '1) coverage 是真实核心主题，3–6 条互不重复；',
      '2) prerequisites 没有就给空数组，不要编造；',
      '3) overview 不少于 40 字、不超过 400 字。',
      ...outputRule('{"label":"…","overview":"…","coverage":["…"],"prerequisites":["…"],"outcomes":["…"]}'),
    ].join('\n');
  },
};

/* ------------------------------ 汇总导出 -------------------------------- */

/**
 * T5–T10 的 prompt 规格。主代理把它合并进 ./tasks.ts 的 TASK_PROMPT_SPECS：
 * `{ ...TASK_PROMPT_SPECS, ...CONTENT_TASK_PROMPTS }`（同键覆盖兜底实现）。
 */
export const CONTENT_TASK_PROMPTS: Partial<Record<LlmTaskId, TaskPromptSpec>> = {
  T5: t5Spec,
  T6: t6Spec,
  T7: t7Spec,
  T8: t8Spec,
  T9: t9Spec,
  T10: t10Spec,
  T11: t11Spec,
};
