# Knowledge Navigator（知识导航）

LLM 驱动的「关键词节点导航」学习助手——先诊断你的认知边界，再由你自主选关键词下钻/发散，形成可导出、可导入续学的个人知识谱系。**纯前端本地 Web 应用，无后端、无遥测，apiKey 只存本机。**

**当前版本 0.5.7**（状态：成品，M0–M13 已交付；0.5.7 统一全站动效语言、可反转退场与实时减少动态效果；0.5.6 集中修复入口草稿与空自述、四个弹窗的键盘焦点、判断幂等与撤销、候选回看、手机端导航、明暗对比度、成本与报告文案及节点页信息层级等 11 项可用性问题；0.5.5 合并自动保存写事务、加 LLM 请求去重/取消/总期限与失败记账、流式渲染节流与术语并行加载）。默认 `mockMode = true`，T1–T12 全流程用确定性假数据即可跑通（不烧 token）；接真模型只需在设置页关闭 mock 并填 Base URL / apiKey / Model。

## 界面预览

> 以下截图为 0.5.3 浏览器版，**开着默认 mock 模式**（内置示例题库与示例正文，不是真实模型输出），方便你复现同一套界面。

**入口向导**：先选方向（可逐级细分），再自述印象或直接开始小测，最后落到认知边界报告；也可以在方向选择下面通过「或」进入「定向直达」卡片，直接学一个方向或固定知识点（不强制小测，随时可补测）。

![入口向导](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/entry.png)

**认知边界报告**：测量收敛出的掌握度、建议起点与错点分析；从这里「进入」或直接去知识树。

![认知边界报告](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/report.png)

**知识点正文**：定义 / 关键机制 / 常见误区 / 下一步四段收束，正文里的术语是胶囊，右侧是「下一词」候选——点哪个才生成哪个。

![知识点正文](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/node.png)

**知识树**：根在上、由大到小往下生长；卡片越宽表示往下还有越多概念，圆点填充表示看过没，小格是难度。可切「层级先后 / 由易到难」两种排序。

![知识树](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/tree.png)

**随身问答助手**（Alt+Q）：不离开当前页就能带着这一页的上下文追问；窗口可拖动、可缩放。

![随身问答助手](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/assistant.png)

## 文档
- [DESIGN.md](DESIGN.md) — 设计系统（暖纸底 / 墨黑 / 语义多色，胶囊组件与动效口径）

> 内部施工文档（项目书、Agent 施工守则、进度流水、需求源对话）不随本仓库公开。

## 从 npm 安装

npm 上已有 `knowledge-nav` 包；可运行 `npm view knowledge-nav version` 查看已发布的 latest。仓库当前版本为 0.5.7（本版统一全站动效语言、可反转退场与实时减少动态效果；0.5.6 为入口、键盘、移动端、可读性与信息层级的 UX 修复；0.5.5 为性能与数据安全修复）。

```bash
npx knowledge-nav          # 直接跑 npm 上的最新版，不装到全局
# 或
npm i -g knowledge-nav     # 全局安装后，随时敲 knowledge-nav
```

- 包页：<https://www.npmjs.com/package/knowledge-nav>
- 启动后固定服务在 <http://127.0.0.1:4173/>（学习数据按端口隔离，所以不乱换端口）；关掉终端窗口即停止。
- 包内自带构建好的 `dist/`，**首次启动不需要装依赖或构建**，秒开。想自己改源码再用源码跑，见下面的「快速开始」。
- `--port 4174` 换端口（会另起一份空数据）、`--no-open` 不自动开浏览器、`--rebuild` 强制重建（仅源码仓库里有效）。

## 快速开始
```bash
npm install
npm run dev        # http://localhost:5173
```

- 默认 mock 模式：无需 apiKey，入口→细分方向/定向直达→自述/小测→边界报告→关键词节点→候选下钻/刷新→术语弹窗/详细→知识树→书签/错题本→导出/导入 全链路可走。
- 真模型：设置页关闭「先用示例试试」（mockMode），填 Base URL（默认 `https://api.deepseek.com`）/ API Key / Model（默认 `deepseek-chat`）。网关走 Vercel AI SDK：默认 `@ai-sdk/deepseek`，自定义端点走 `@ai-sdk/openai-compatible`（OUTLINE §7.1 / §16.1）。内置 9 个厂商预设（DeepSeek / OpenAI / 通义千问 Token Plan / 硅基流动 / 智谱 / Moonshot 等），可拉取模型列表再选。
- 数据持久化在本机 IndexedDB（Dexie）：工作副本自动保存会合并同一轮变更，写库期间发生的变更折叠成下一份最新快照，滚动位置只写视图表；页面隐藏/离开时再触发一次 flush。导出为规范化 JSON（含 SHA-256 校验，**只含学习数据、绝不含 apiKey**），可导入续学。

### 双击启动（Windows，不用开终端）

- 双击 **`launcher/启动知识导航.vbs`**：检查依赖 → 按需构建 → 起本地服务（默认 <http://127.0.0.1:4173/>）→ 打开浏览器。首次运行要装依赖、构建（约几分钟），之后秒开。
- 启动时窗口最小化在任务栏（标题「知识导航 · 本地服务」），**关掉它即停止服务**；日志在 `.launcher/last-run.log`。
- 端口固定 4173，被占用会直接报错退出（学习数据按端口隔离，换端口等于另起一份空库）；`launcher/启动知识导航（调试）.bat` 是可见控制台版，排错时用。
- 桌面快捷方式：右键 `启动知识导航.vbs` → 发送到 → 桌面快捷方式，图标指到 `launcher/icon.ico`。
- 等价命令：`npm start`（同一套流程） / `npm run serve`（只起服务，不检查依赖也不构建）。
- 细节见 [launcher/README.md](launcher/README.md)。

### 桌面应用（Windows 安装包）

不想开浏览器？用打包好的桌面版：

- 安装包：[Releases / v0.5.3](https://github.com/xinghe-1018/knowledge-nav/releases/latest) 里的 `knowledge-nav-0.5.3-win-x64-setup.exe`（约 120 MB）。
- 双击安装（默认装到 `%LOCALAPPDATA%\Programs\知识导航`，桌面与开始菜单生成「知识导航」快捷方式）。运行后是一个独立窗口，内置本地服务（固定 `127.0.0.1:4173`），**关窗口即退出**。
- **数据独立**：桌面版用自己的一套浏览器配置（独立 IndexedDB），你之前用浏览器版学的东西不会自动出现；要带过去，用「设置 → 导出」存一份，再到桌面版「导入」，反过来也一样。别同时开浏览器版和桌面版。
- 安装包未做代码签名：首次运行 Windows SmartScreen 会拦一下，点「更多信息 → 仍要运行」。
- 自己出包：`npm run dist:win`（安装包落在 `release/`）；只想跑未打包版用 `npm run app`。

## 命令
| 命令 | 作用 |
|---|---|
| `npm start` | 启动器：检查依赖 → 按需构建 → 起服务 → 开浏览器（见上） |
| `npm run serve` | 只起本地服务（托管 `dist/` + `/llm-proxy` 同源代理，默认 4173） |
| `npm run app` | 跑 Electron 桌面版（未打包，加载本仓库 `dist/`） |
| `npm run dist:dir` | 打未压缩的桌面应用目录（`release/win-unpacked`） |
| `npm run dist:win` | 打 Windows 安装包（NSIS，`release/*-setup.exe`） |
| `npm run dev` | 本地开发（Vite） |
| `npm run build` | `tsc --noEmit` + 生产构建（路由级代码分割 + 按包 manualChunks） |
| `npm run typecheck` | 只做 TypeScript 检查（根 `tsconfig.json`） |
| `npm run preview` | 预览生产构建 |
| `npm run test` | vitest 单测（883 例 / 70 文件） |
| `npm run test:watch` | vitest watch |
| `npm run test:e2e` | Playwright e2e（86 例；先 `npx playwright install chromium`，或用系统 Edge） |

### 发布到 npm（维护者）

- 以后推送 `v*` tag 会触发 `.github/workflows/publish.yml`：校验 tag 与 `package.json` 版本一致 → `npm ci` → 单测 → 构建 → `npm publish --access public`。也可以在 Actions 里手动 `workflow_dispatch`，输入已有 tag（如 `v0.5.7`）。
- 使用 npm Trusted Publishing（GitHub OIDC，`id-token: write`），仓库里不需要长期 npm token。首次或更换 workflow 名时，需在 npm 包设置 → Trusted publishing 添加 GitHub Actions：owner `xinghe-1018`、repo `knowledge-nav`、workflow `publish.yml`，并允许直接 `npm publish`。
- 若日志报 `E404 ... PUT https://registry.npmjs.org/knowledge-nav`，且 OIDC token exchange 失败，先检查 npm Trusted Publisher 的上述三项和「允许直接 npm publish」；`NODE_AUTH_TOKEN` 是 setup-node 的占位值，不代表配置了 npm token。
- 若该版本已发布，发布步骤会跳过；这个 workflow 不打包 Windows 安装包，也不创建 GitHub Release。

## 核心交互（对应硬约束）
- **双入口 + 定向直达**（H1 / H16）：A 自述印象 → 模型抽取 → 小测量确认边界；B 直接选方向 → 小测量（两条路都以第一步所选最深方向为基准，H1 未改）；C 入口「定向直达」输入方向或知识点 → 确认门（复用/新建、粒度、归属方向）→ 直接进内容页，**不强制小测**，确认门「先诊断边界」与内容页「补一次边界诊断」随时可补。
- **方向逐级细分**（§6.7）：T1 方向分解，depth 上限默认 3（设置 1–4），到叶子停止；禁止「父 label + 后缀」拼造子方向。每个方向点开先出详细说明（T11），确认后再进入下一步。
- **自适应小测量**（§6.1）：对升错降/转真实前置，收敛知识边界而非打分；Elo 在线校准（M1），BKT 可切换（M5）。8 题上限、≥3 题可提前交卷。
- **候选只是预节点**（H4）：模型给候选关键词，点击才懒生成内容；同缓存键命中不重烧 token。正文里更细的关键词（`[[kw:]]`）与专业术语（`[[term:]]` + 自动识别缩写）都可点开，前者压栈下钻，后者先出简介弹窗。
- **刷新 = 整批全换**（H5）：方向与粒度都换，可见批与历史批恒 disjoint（本地过滤兜底）；新批与上批交集 ≥3 自动重试。
- **别名去重**：点击候选先走确定性归一（canonicalKey / label / aliases），判决缓存，再兜底 T9 判重；合并后把新叫法追加进 `aliases`，不硬编码领域词表。
- **回退只退视图**（H6）：viewStore 压栈/回退永不修改认知状态与学习记录。
- **术语简介弹窗不压栈**（H8），「详细」页压栈（H9）；右键知识点/术语可开**悬浮详细窗**（同样不压栈，最多 3 个，可拖可缩放且记尺寸）。
- **难度维度**：每个知识点带 1–5 难度（入门/基础/进阶/深入/挑战），来源按「模型标注 → 按树深估算 → 术语取最难提及者」降级；知识树能按「层级先后 / 由易到难」排序。
- **随身问答助手**（T12）：Alt+Q 开合，带着当前页上下文追问，可看它引用了哪些页面内容。
- **定向直达**（H16，M13）：入口方向选择下方的紧凑卡（与方向选择之间用「或」分隔；设置项「入口显示定向直达」可关），0 新 LLM 任务——本地归一 + 已有节点/方向池/术语库联想；同键复用走 identity 三层（别名去重），不写测量证据；归属方向可选已有方向或方向池，默认继承上次选择。
- **谱系 = 插件内工作副本**实时更新；用户确认 → 导出本地 JSON（数据层）；导入先问覆盖/合并，合并冲突逐项确认（H13）。
- **正确率分级**（§8）：v1 来源标注 + 置信度 + 高风险 disputed 提示 + 用户纠错；T10 自检；v2 规划 RAG。
- **纯本地**：无后端、无遥测；导出文件不含 apiKey；`/llm-proxy` 只是本机同源代理（部分厂商端点不带 CORS 时兜底）。

## 快捷键
| 按键 | 作用 |
|---|---|
| `Alt+Q` | 开关随身问答助手（球 ↔ 窗） |
| `Alt+B` | 打开书签页 |
| `S` | 收藏当前知识点（节点页） |
| `R` | 刷新候选（节点页） |
| `Shift+1…5` | 收藏第 1–5 个候选关键词到书签 |
| `Esc` | 关闭谱系抽屉 / 纠错 / 悬浮窗 |
| `方向键`（焦点在悬浮窗右下角手柄上） | 缩放悬浮窗；`Shift+方向键` 步长 ×3 |
| `Home` / 双击手柄 | 悬浮窗恢复默认尺寸 |

## 代码结构
- `src/types/` — 全量数据模型：zod schema 为唯一来源，类型 `z.infer` 派生；`factories.ts` 新建默认值与导出用设置（显式挑字段，杜绝 apiKey 泄漏）。
- `src/lib/` — `canonicalKey` 概念键归一化（§6.6，符号词化保证 C++/C#/C 不并键）、id 生成、全局常量、`appNav` 路由映射、厂商预设。
- `src/stores/` — `settingsStore`（§3.2 默认参数，update 过 zod）、`viewStore`（视图栈上限 50，永不碰认知状态）、`cognitionStore`（节点/边/谱系状态/批次/测量记录/合并）、`assistantStore`、`bookmarkStore`。
- `src/services/` — 业务引擎：
  - `llm/`：`contracts.ts`（T1–T12 输入/输出 zod + 跨字段契约）、`gateway.ts`（输入校验→缓存→AI SDK generateObject/streamObject→输出校验→修复重试 ≤2→降级；网络退避；超时/取消分类；bypassCache）、`providers/`（aiSdk / mock）、`mock/fixtures.ts`（确定性假数据）、`cache.ts`（Memory + Persistent 写穿 Dexie）、`cost.ts`、`prompts/`。
  - 测量：`elo.ts` / `bkt.ts` / `quizEngine.ts` / `quizPortrait.ts` / `selfReport.ts` / `measurement.ts`。
  - 导航：`markup.ts`（`[[term:key|文本]]`/`[[kw:key|文本]]` 无损切段）、`autoTerms.ts`（未打标记的缩写也能点）、`candidateEngine.ts` / `candidateSelection.ts` / `nodeContent.ts` / `termLookup.ts` / `contentGuard.ts` / `dedupe.ts` / `hierarchy.ts`（父子边唯一入口）/ `keywordNav.ts` / `viewNavigator.ts`。
  - 谱系/树：`genealogy.ts` / `knowledgeTree.ts` / `treeLayout.ts`（elkjs mrtree + 纯 TS tidy 降级）/ `treeFlow.ts` / `treeHoverHighlight.ts` / `retrieval/` + `src/workers/retrieval.worker.ts`（树布局/术语索引/搜索/相似度下沉 Worker）。
  - 随身问答：`assistant/`（上下文裁剪、对话存储、T12 调用）。
  - 持久化：`persistence/db.ts`（Dexie 多表，含 llmCache）、`autoSave.ts`、`exportImport.ts`、`mergeEngine.ts`（planMerge 冲突裁决 + 覆盖前备份 3 份 + listBackups/restoreFromBackup）。
  - 其他：`difficulty.ts` / `bookmarks.ts` / `termIndex.ts` / `update/` + `updateCheck.ts`（检查更新）/ `backend.ts`（`initializeBackend()` 一次装配）/ `budget.ts` / `offline.ts` / `targetEntry.ts`（定向直达：归一/联想/复用建点/归属方向）。
- `src/pages/` — 10 个功能页（Entry / Onboarding / Quiz / Node / Term / Tree / Terms / Bookmarks / Mistakes / Settings）+ NotFound，全部 `React.lazy` 路由级分割；顶栏 6 项：入口 / 知识树 / 书签 / 术语库 / 错题本 / 设置。
- `src/components/` — 通用组件库（Button/Card/Chip/Badge/Field/Skeleton/三态 StateViews/MasteryDot/PageHeader/MarkdownView/Icon/TermPopover/GenealogyDrawer 等）+ 入口定向 `entry/`（TargetPicker / TargetConfirm）+ 悬浮体系 `floating/`（FloatingWindow 可拖可缩放 / FloatingDetailWindow / ContextMenu / geometry）+ `assistant/` + `settings/`（5 个 tab 子组件）+ AppLayout。
- 设置页按 5 个 tab 组织：模型 / 学习 / 数据 / 成本 / 关于（关于里能看版本并检查更新：Web 版查 npm，桌面版查 GitHub Release 且要求有安装包资产）。
- 已采纳组件（§16）：elkjs / fuse.js / fastest-levenshtein / react-markdown + remark-gfm / @xyflow/react / Dexie / zod / Vercel AI SDK。

## 验收（实测，0.5.7）
- `tsc --noEmit`：0 错（217 个文件）。
- `vitest`：**883 例 / 70 文件全绿**（算法单测 + 契约 + 持久化 + 合并冲突 + 别名去重 + 浮窗几何 + 定向直达 + 自动保存合并/取消与去重 + 流式渲染调度 + 500 节点性能压测 + 入口草稿/幂等判断/成本分组等回归）。
- `vite build`：通过，46 个 asset（44 js + 2 css，js 合计 4.73 MB，路由与 elk/flow/ai/vendor/dexie 按包分割；React 为生产版）。
- `Playwright e2e`：**86 例全绿**（双入口/定向直达/细分/测量/候选下钻/刷新交集/回退/术语弹窗与详细/中文 kw 下钻/知识树层级与密度/难度排序/暗色主题/导入冲突/悬浮窗缩放/助手窗/书签与快捷键，入口草稿、弹窗焦点、幂等判断、移动端和对比度等回归，以及统一动效时长 token、退出中途反转、路由淡入和减少动态效果）。
- `动效对比实测`（生产构建 / Edge headless / 5 次交替 A/B，每次 6 轮开合「学者等级」弹层）：主线程 TaskDuration 中位 27.36 → 26.88 ms/轮（−1.8%）；帧间隔中位均 7 ms、P95 均 7.1 ms、>50 ms 帧为 0；入口 ready 126.6 → 125.6 ms。StyleDuration 3.96 → 4.89 ms（重算次数 56.3 → 50.3），ScriptDuration 2.12 → 2.50 ms，合计任务时间仍略降；JS 4,725,324 → 4,729,750 B、CSS 73,924 → 75,548 B（未压缩），仍 46 个 asset。减少动态设置与浅/深色、375/1440 宽度的截图和布局实测见外置证据目录（不入库）。
- 前端目检：纸白+墨黑+语义多色，暗色 `data-theme` 生效，空/错/加载三态齐全，全键盘可达 + skip-link。

## 里程碑进度
- [x] M0 脚手架 + 全类型 + mock LLM
- [x] M1 测量（T1–T4，Elo 在线校准）
- [x] M2 导航核心循环（T5–T9）
- [x] M3 知识树（elkjs）+ 谱系
- [x] M4 持久化 + 导入导出（合并冲突逐项确认 + 备份恢复）
- [x] M5 正确率打磨（BKT 可切换 + 预算 + 离线降级）
- [x] M6 界面游戏化（营地画风 / 胶囊与多色 / 手账动效 / 游戏向导语气）
- [x] M7 未生成节点先简介、术语先简介再详解、别名去重
- [x] M8 右键悬浮详细窗、设置拆 5 个 tab、检查更新
- [x] M9 随身问答助手（T12，Alt+Q）
- [x] M10 悬停高亮、暗色白边、导出只含学习数据、入口「换一批」
- [x] M11 检索后端下沉 Web Worker、悬停命令式 DOM、视口裁剪
- [x] M12 胶囊实心、顶栏减负、术语悬浮窗、书签键 S + Alt+B、版本与检查更新
- [x] M12.1 两个悬浮窗可拖拽缩放（方向键可调、尺寸记忆）+ 去掉下缘硬投影
- [x] M13 定向直达：入口紧凑卡 + 确认门 + 内容页补测提示（H16，0 新 LLM 任务）

## 已知边界
- **桌面安装包仍是 0.5.3**：0.5.4 至 0.5.7 是 npm/源码版本，包含许可证与包元数据、性能/数据安全、UX 与动效修复，但没有重打桌面安装包。需要最新行为请用 npm 版或源码（以 npm 实际 latest 为准），安装包重打仍走下面的手动流程。
- **安装包发布靠手动**：每次发版要自己 `npm run dist:win` 再把 exe 传到 Releases（本仓库没有 CI 自动打包）。
- 真 DeepSeek / 千问冒烟需用户自己的 apiKey（本仓库不含密钥，验收全程 mock）。
- elkjs 打包体积较大（~1.4 MB，仅知识树页加载）；后续可换更轻布局或 wasm。
- 500 节点性能压测已做：buildKnowledgeTree + fallback 布局实测 ~5.5 ms（`tests/unit/perf.test.ts`，宽松上界 2 s 防数量级回归）；浏览器端 ReactFlow 500 节点渲染帧率未单独压测。
- v2 组件（ts-fsrs / transformers.js / orama / pdf.js）为后续规划。
- 部分厂商端点不带 CORS，浏览器直连会被拦：`npm run serve` / 桌面版内置 `/llm-proxy` 同源代理兜底；纯静态托管时这类厂商不可用。

## 许可
MITNC-1.0（MIT + NO CLAUDE），见 [LICENSE](LICENSE)。

除 Anthropic, PBC 及其关联方等「除外方」外，按 MIT 风格条款使用、修改、分发与商用；对除外方不授予任何权利，并保留文本与数据挖掘权。
