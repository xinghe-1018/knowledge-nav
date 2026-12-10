# Knowledge Navigator（知识导航）

LLM 驱动的「关键词节点导航」学习助手——先诊断你的认知边界，再由你自主选关键词下钻/发散，形成可导出、可导入续学的个人知识谱系。**纯前端本地 Web 应用，无后端、无遥测，apiKey 只存本机。**

**状态**：成品。M0–M5 引擎全部实现并接进 UI，验收修复完成。默认 `mockMode = true`，T1–T10 全流程用确定性假数据即可跑通（不烧 token）；接真模型只需在设置页关闭 mock 并填 baseUrl / apiKey / model。

## 界面预览

> 截图为浏览器版（关闭 mock 模式、用真实模型生成的学习内容）。

**入口向导**：先选方向（可逐级细分），再自述印象或直接开始小测，最后落到认知边界报告。

![入口向导](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/entry.png)

**知识点正文**：一句话定义、关键机制、常见误区，正文里的术语是胶囊，右侧是「下一词」候选——点哪个才生成哪个。

![知识点正文](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/node.png)

**知识树**：根在上、层级往下生长；卡片越宽表示往下还有越多概念，圆点填充表示看过没，小格是难度。

![知识树](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/tree.png)

**术语库**：跨知识点自动收集的术语，按难度排序，点开是简介弹窗，可再看详细页。

![术语库](https://raw.githubusercontent.com/xinghe-1018/knowledge-nav/main/docs/screenshots/terms.png)

## 文档
- [DESIGN.md](DESIGN.md) — 设计系统（暖纸底 / 墨黑 / 语义多色，胶囊化胶囊组件与动效口径）

> 内部施工文档（项目书、Agent 施工守则、进度流水、需求源对话）不随本仓库公开。

## 从 npm 安装（免下载）

已经发布到 npm，不需要克隆仓库、也不用装依赖：

```bash
npx knowledge-nav          # 直接跑，不装到全局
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

- 默认 mock 模式：无需 apiKey，入口→细分方向→自述/小测→边界报告→关键词节点→候选下钻/刷新→术语弹窗/详细→知识树→导出/导入 全链路可走。
- 真模型：设置页关闭 mockMode，填 Base URL（默认 `https://api.deepseek.com`）/ API Key / Model（默认 `deepseek-chat`）。网关走 Vercel AI SDK：默认 `@ai-sdk/deepseek`，自定义端点走 `@ai-sdk/openai-compatible`（OUTLINE §7.1 / §16.1）。
- 数据持久化在本机 IndexedDB（Dexie）：工作副本自动保存（2s debounce + 页面隐藏时 flush），刷新/重开不丢；导出为规范化 JSON（含 SHA-256 校验，**绝不含 apiKey**），可导入续学。

### 双击启动（Windows，不用开终端）

- 双击 **`launcher/启动知识导航.vbs`**：检查依赖 → 按需构建 → 起本地服务（默认 <http://127.0.0.1:4173/>）→ 打开浏览器。首次运行要装依赖、构建（约几分钟），之后秒开。
- 启动时窗口最小化在任务栏（标题「知识导航 · 本地服务」），**关掉它即停止服务**；日志在 `.launcher/last-run.log`。
- 端口固定 4173，被占用会直接报错退出（学习数据按端口隔离，换端口等于另起一份空库）；`launcher/启动知识导航（调试）.bat` 是可见控制台版，排错时用。
- 桌面快捷方式：右键 `启动知识导航.vbs` → 发送到 → 桌面快捷方式，图标指到 `launcher/icon.ico`。
- 等价命令：`npm start`（同一套流程） / `npm run serve`（只起服务，不检查依赖也不构建）。
- 细节见 [launcher/README.md](launcher/README.md)。

### 桌面应用（Windows 安装包）

不想开浏览器？用打包好的桌面版：

- 安装包下载：[Releases](https://github.com/xinghe-1018/knowledge-nav/releases/latest) 里的 `knowledge-nav-0.3.0-win-x64-setup.exe`（约 116 MB）。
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
| `npm run test` | vitest 单测（528 例 / 50 文件） |
| `npm run test:watch` | vitest watch |
| `npm run test:e2e` | Playwright e2e（46 例；先 `npx playwright install chromium`，或用系统 Edge） |

## 核心交互（对应硬约束）
- **双入口**（H1）：自述印象 → 模型抽取 → 小测量确认边界；或直接选方向 → 小测量。两条路都以第一步所选最深方向为基准。
- **方向逐级细分**（§6.7）：T1 方向分解，depth 上限默认 3（设置 1–4），到叶子停止；禁止「父 label + 后缀」拼造子方向。
- **自适应小测量**（§6.1）：对升错降/转真实前置，收敛知识边界而非打分；Elo 在线校准（M1），BKT 可切换（M5）。
- **候选只是预节点**（H4）：模型给候选关键词，点击才懒生成内容；同缓存键命中不重烧 token。
- **刷新 = 整批全换**（H5）：方向与粒度都换，可见批与历史批恒 disjoint（本地过滤兜底）。
- **回退只退视图**（H6）：viewStore 压栈/回退永不修改认知状态与学习记录。
- **术语简介弹窗不压栈**（H8），「详细」页压栈（H9）；正文内更细关键词点击下钻压栈（H10）。
- **谱系 = 插件内工作副本**实时更新；用户确认 → 导出本地 JSON（数据层）；导入先问覆盖/合并，合并冲突逐项确认（H13）。
- **正确率分级**（§8）：v1 来源标注 + 置信度 + 高风险 disputed 提示 + 用户纠错；T10 自检；v2 规划 RAG。

## 代码结构
- `src/types/` — OUTLINE §5 全量数据模型：zod schema 为唯一来源，类型 `z.infer` 派生；`factories.ts` 新建默认值与导出用设置（显式挑字段，杜绝 apiKey 泄漏）。
- `src/lib/` — `canonicalKey` 概念键归一化（§6.6，符号词化保证 C++/C#/C 不并键）、id 生成、全局常量、`appNav` 路由映射。
- `src/stores/` — `settingsStore`（§3.2 默认参数，update 过 zod）、`viewStore`（视图栈上限 50，永不碰认知状态）、`cognitionStore`（节点/边/谱系状态/批次/测量记录/合并）。
- `src/services/` — 业务引擎：
  - `llm/`：`contracts.ts`（T1–T10 输入/输出 zod + 跨字段契约）、`gateway.ts`（输入校验→缓存→AI SDK generateObject/streamObject→输出校验→修复重试 ≤2→降级；网络退避；超时/取消分类；bypassCache）、`providers/`（aiSdk / mock）、`mock/fixtures.ts`（确定性假数据，真实相关概念表）、`cache.ts`（Memory + Persistent 写穿 Dexie）、`cost.ts`、`prompts/`。
  - 测量：`elo.ts` / `bkt.ts` / `quizEngine.ts` / `selfReport.ts` / `measurement.ts`。
  - 导航：`markup.ts`（`[[term:key|文本]]`/`[[kw:key|文本]]` 无损切段）、`candidateEngine.ts` / `candidateSelection.ts` / `nodeContent.ts` / `termLookup.ts` / `contentGuard.ts` / `dedupe.ts` / `viewNavigator.ts`。
  - 谱系/树：`genealogy.ts` / `knowledgeTree.ts` / `treeLayout.ts`（elkjs mrtree + 纯 TS tidy 降级）。
  - 持久化：`persistence/db.ts`（Dexie 11 表，含 llmCache）、`autoSave.ts`、`exportImport.ts`、`mergeEngine.ts`（planMerge 冲突裁决 + 覆盖前备份 3 份 + listBackups/restoreFromBackup）。
  - 装配/打磨：`backend.ts`（`initializeBackend()` 一次装配：恢复→自动保存→缓存 hydrate→离线监听）、`budget.ts` / `offline.ts`。
- `src/pages/` — 7 功能页（Entry / Onboarding / Quiz / Node / Term / Tree / Settings）+ NotFound，全部 `React.lazy` 路由级分割。
- `src/components/` — 通用组件库（Button/Card/Chip/Badge/Field/Skeleton/三态 StateViews/MasteryDot/PageHeader/MarkdownView/Icon/TermPopover/GenealogyDrawer 等）+ AppLayout。
- 已采纳组件（§16）：elkjs / fuse.js / fastest-levenshtein / react-markdown + remark-gfm / @xyflow/react / Dexie / zod / Vercel AI SDK。

## 验收（实测）
- `tsc --noEmit`：0 错。
- `vitest`：**528 例 / 50 文件全绿**（算法单测 + 契约 + 持久化 + 合并冲突 + 500 节点性能压测 + 回归）。
- `vite build`：通过；主 chunk ~27kB，elk/flow 仅 /tree 加载，ai/react/vendor/dexie 按包分割。
- `Playwright e2e`：**46 例全绿**（双入口/细分/测量/候选下钻/刷新交集/回退/术语弹窗与详细/中文 kw 下钻/知识树合并/暗色主题/导入冲突等）。
- 前端目检：纸白+墨黑+蓝，暗色 `data-theme` 生效，空/错/加载三态齐全，全键盘可达 + skip-link。

## 里程碑进度
- [x] M0 脚手架 + 全类型 + mock LLM
- [x] M1 测量（T1–T4，Elo 在线校准）
- [x] M2 导航核心循环（T5–T9）
- [x] M3 知识树（elkjs）+ 谱系
- [x] M4 持久化 + 导入导出（合并冲突逐项确认 + 备份恢复）
- [x] M5 正确率打磨（BKT 可切换 + 预算 + 离线降级）
- [x] 成品化：引擎全接进 UI + 验收修复（H13 冲突屏 / §6.6 手动合并 / H8·H10 标记覆盖 / 性能分割 / 审计 MAJOR×9 + MINOR 多数）

## 已知边界
- 真 DeepSeek 冒烟需用户自己的 apiKey（本仓库不含密钥，验收全程 mock）。
- elkjs 打包体积较大（~1.4MB，仅知识树页加载）；后续可换更轻布局或 wasm。
- 500 节点性能压测已做：buildKnowledgeTree + fallback 布局实测 ~5.5ms（`tests/unit/perf.test.ts`，宽松上界 2s 防数量级回归）；浏览器端 ReactFlow 500 节点渲染帧率未单独压测。
- v2 组件（ts-fsrs / transformers.js / orama / pdf.js）为后续规划。

## 许可
MIT，见 [LICENSE](LICENSE)。
