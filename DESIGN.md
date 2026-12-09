# 设计系统 — Knowledge Navigator

风格：**Minimalism & Swiss**（干净 / 留白 / 网格 / 高对比 / 几何无衬线 / 单一强调色）。
基调由 OUTLINE §3.2 固定，状态色由 §9.6 固定；本文件是落码后的 token 速查，供 M1–M3 复用。

## 色板（src/index.css @theme）
| token | 值 | 用途 |
|---|---|---|
| paper | #FAFAF7 | 应用背景（纸白） |
| surface | #FFFFFF | 卡片 |
| sunken | #F4F4EF | 内嵌/输入底 |
| ink | #1A1A1A | 主文字（墨黑） |
| ink-soft | #45453F | 次文字 |
| muted | #6E6E66 | 三级文字（对 paper 对比 ≥4.5:1） |
| line / line-strong | #E7E6DF / #D8D7CE | 边框 |
| accent / accent-hover | #2563EB / #1D4ED8 | 唯一强调蓝（链接/主按钮/focus） |
| accent-soft / accent-line | #EEF3FE / #C7D7FB | 强调浅底/浅边 |
| mastery-unknown/blurry/understood/applied/confused | #9CA3AF/#F59E0B/#34D399/#8B5CF6/#EF4444 | §9.6 掌握度状态色（仅作语义色点，不做装饰渐变） |
| danger/warning/success | #DC2626/#D97706/#059669 | 语义反馈 |

## 字体
中文优先系统栈：Inter（若本机有）→ system-ui → Segoe UI → PingFang SC → Microsoft YaHei → Noto Sans SC。
不引网络字体（纯前端离线可跑）。标题 tracking-tight / 600；正文 line-height 1.6。

## 形状与动效
圆角 sm6 / md10 / lg14 / xl20；阴影极轻（card / pop）。hover 过渡 200ms；尊重 prefers-reduced-motion。

## 可达性（铁律 10）
focus-visible 2px 强调蓝描边；正文对比 ≥4.5:1；点击元素 cursor-pointer；图标用内联 SVG（禁 emoji）；
三态组件 EmptyState/ErrorState/LoadingState 全站统一；全键盘可达；响应式 375/768/1024/1440。

## 组件（src/components/ui/）
Icon · Button · Card · Chip · Badge · Field(TextInput/TextArea/Select/Toggle) · Skeleton ·
EmptyState/ErrorState/LoadingState · MasteryDot · PageHeader · MarkdownView（react-markdown+remark-gfm，[[term]]/[[kw]] 自定义渲染）。

## 主题（亮 / 暗）
两套配色共用一套 token：亮色是 `@theme` 里的默认值，暗色是 `[data-theme='dark']` 对同一批 `--color-*` 的覆盖。
组件**不按主题分支**，只写 `bg-paper / text-ink / border-line` 这类 token 类；主题只落一个 `<html data-theme>`（App.tsx 订阅 settings.theme）。

| token | 亮（纸白） | 暗（墨黑） |
|---|---|---|
| paper / surface / sunken | #FAFAF7 / #FFFFFF / #F4F4EF | #131311 / #1B1B18 / #24241F |
| ink / ink-soft / muted | #1A1A1A / #45453F / #6E6E66 | #F3F2EC / #D4D3C9 / #9B9A90 |
| line / line-strong | #E7E6DF / #D8D7CE | #2C2C26 / #3F3F36 |
| accent / hover / soft / line | #2563EB / #1D4ED8 / #EEF3FE / #C7D7FB | #3B82F6 / #8AB4FF / #17233C / #2B4370 |

补充约束：React Flow 的控制条、背景点阵、缩略图（bgColor/maskColor）必须用 CSS 变量而不是写死色值，否则暗色下会亮成一块；
正文首行若与页面 h1 同名（`# 概念名` / `## 概念名`），渲染前用 `stripDuplicateHeading` 去掉，避免标题连读两遍。


## 友好化改版（2026-12-08 晚，用户改令：加配色 / 加动效 / 该用胶囊用胶囊）

取代上一版「单强调色 Swiss」气质。仍禁 AI 紫渐变、禁路由动画、禁 hover 位移 >2px。

### 色板（语义多色，亮/暗各一套 token）
| 语义 | 亮 | 暗 | 用途 |
|---|---|---|---|
| 纸底 paper | #fbf9f4 | #14120d | 页面底（暖纸感） |
| 凹陷 sunken | #f5f1e8 | #1d1a14 | 输入/代码/编号底 |
| 线 line / line-strong | #ece7dc / #e0d9c9 | #2a2620 / #3a352c | 卡片描边 |
| 蓝 accent | #2563eb | #60a5fa | 概念/导航/术语胶囊/主按钮 |
| 青 teal | #0f9488 | #2dd4bf | 下钻/行动/关键词胶囊/「下一步」「实践建议」 |
| 琥珀 warning | #d97706 | #fbbf24 | 误区/提醒/编号胶囊/「边界提醒」 |
| 紫 violet | #7c3aed | #a78bfa | 延伸思考/引用块（语义紫，非渐变） |
| 绿 success | #059669 | #34d399 | 掌握/应用关系/答对 |
| 红 danger | #dc2626 | #f87171 | 没懂/答错/危险操作 |
每色配 -soft（浅底）与 -line（描边）变体；暗色值见 src/index.css [data-theme='dark']。

### 胶囊规则（rounded-full）
术语标记、关键词标记、关系 Badge、eyebrow、候选编号、quiz 选项字母、ol 编号、callout 标签、mastery 切换按钮一律胶囊；
卡片/输入/选项行用 rounded-xl（12–16px），不再用方角小 chip。

### 正文结构化（MarkdownView）
- h2/h3 章节标题 = 语义色图标胶囊 + 标题 + 尾部 hairline；语义映射：概念→蓝 book、误区→琥珀 alert、下一步→青 compass、来源→灰 link、其余→紫 sparkles。
- ul 行 = 圆角卡片 + 蓝色圆点；ol 行 = 圆角卡片 + 琥珀编号胶囊（CSS counter）。
- （补充说明）（延伸思考）（实践建议）（边界提醒）四类收尾段 = 对应色系 callout 卡片（蓝/紫/青/琥珀），标签胶囊 + 正文。
- blockquote = 紫底圆角引用卡；code 内联 = 胶囊底。

### 动效（Emil 门控，reduced-motion 全局降级）
- kn-stagger：列表/章节/候选/选项子元素 kn-rise 260ms 交错 40ms（上限 320ms），内容「落」到纸上。
- capsule:hover translateY(-1px) 150ms；pressable:active scale(.98)。
- 沿用 relaxed 包：模态 pop 160–200ms、抽屉 280ms cubic-bezier(.32,.72,0,1)、刷新交叉淡入。
- 不做：路由转场、磁吸 hover、弹性过冲。

目检图：.preview/friendly/01–07（入口两步/quiz/报告/节点亮/节点暗/入口暗）。

## 游戏化 HUD（G1，2026-12-08 晚）

E 晨雾玻璃为底，叠加克制的游戏隐喻（只读展示层）：
- 顶栏：渐变头像（teal→accent）+ 绿色 LevelBadge（Lv.n 职称，随理解+应用节点数升阶）；CostMeter 为琥珀金币胶囊「◈ n tokens · 缓存 n%」，超预算转红。
- 数值可视化：掌握度 = XP 条（渐变填充 + n/100 mono，role=progressbar）；难度 = 5 枚菱形 pips（琥珀点亮）；二者值均来自引擎置信度/难度，无独立数值系统。
- 手感：候选卡/Chip 硬投影 0 3px 0（chip-quest），主按钮 btn-solid 按压收回 1px；候选编号为 kbd 方帽（数字键 1–9 真实可用）。
- 内容游戏标签：补充说明=物品、延伸思考=稀有、实践建议=任务、边界提醒=陷阱；列表行左侧 4px 语义色条。
- 边界：不做积分商城/连击/音效/路由动画；reduced-motion 降级保留；暗色同套 token。

## 语气（游戏向导腔，2026-12-08 晚）

- 人格：轻松教练/游戏向导。短句、口语、鼓励式；概念=关卡，讲清「解决什么问题 / 在哪踩坑 / 下一步往哪走」。
- 红线：不堆网络烂梗、不喊空口号；术语与事实准确、可核对；不确定照标 disputed/低置信。
- 覆盖：真模型 system 基座（T1–T10）、mock 文案、UI 微文案（快捷键提示/空态/测量副标题）。
- 词汇表：进关/下钻/换一批/交卷/点亮/踩坑/翻车；禁用：赋能/抓手/闭环式八股。

## cozy 营地贴纸风（2026-12-08 晚，取代 E 玻璃）

- 底：暖纸 #f6efdf + 26px 点阵（暗色夜营 #1d2419 + 浅点阵）；卡片 #fffbf2 贴纸：2px 墨边 + 硬投影 0 4px 0 线色；无磨砂、无渐变玻璃。
- 色：墨 #33402e / 绿 #3f7d4e（行动）/ 湖蓝 #4a7fa5（导航）/ 琥珀 #c07a2c（提醒）/ 锈 #a4553f（延伸）/ 木 #8a5a33（等级·金币）。
- 形：圆角保留但边加粗；XP 条斜纹填充；难度=叶形 pips；callout 虚线边 + 实底标签胶囊。
- 图标：Icon 组件自绘线性图标（stroke=currentColor），营地语义（tent/campfire/chest/flag/signpost/map/coin/leaf…）+ 学科语义（code/sigma/atom/flask/scroll/globe/chart/heart/palette…）；**不用 emoji 当图标**。
- 游戏隐喻与教练腔文案沿用 §游戏化 HUD / §语气 两节。

## 动效包 A·手账营地（2026-12-08 晚，用户三选一定 A）

- 文字：章节手绘琥珀下划线（描线 320ms）；术语/关键词荧光笔扫过 240ms；旁注/引用本机楷体；数字 tabular-nums。
- 动效：peel-in 200ms（偶发容器一次）；XP 斜纹流动（内层 transform）+ count-up 300ms；整批刷新 opacity 160ms；升难 pip pop 220ms（--ease-pop）。
- 门控：键盘/高频面零位移零 stagger；保留 stagger 非均匀间隔；reduced-motion 全降级；禁 transition:all 与路由动画；入场不阻塞交互。
- 缓动 token：--ease-out (.23,1,.32,1) / --ease-in-out (.77,0,.175,1) / --ease-drawer (.32,.72,0,1) / --ease-pop (.34,1.56,.64,1)。
