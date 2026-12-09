# 启动器（Windows 双击即用）

不想开终端时用这里的文件启动 Knowledge Navigator。都会起一个只监听 `127.0.0.1` 的本地服务（默认 5180，被占用自动顺延），然后打开浏览器。

| 文件 | 用途 |
|---|---|
| `启动知识导航.vbs` | **日常用这个**。检查 Node → 装依赖（首次）→ 按需构建 → 起服务 → 开浏览器；窗口最小化在任务栏，**关掉窗口即停止服务**。 |
| `启动知识导航（调试）.bat` | 可见控制台版，能实时看到构建/启动日志，排错用。 |
| `launch.mjs` | 启动流程本体（`npm start` 等价）：依赖检查 → 增量构建 → 起服务 → 开浏览器；同一时间只允许一个启动流程（`.launcher/launch.lock`）。 |
| `serve.mjs` | 静态托管 `dist/` + 同源 `/llm-proxy`（浏览器直连被 CORS 拦截时的兜底）；`npm run serve` 等价。 |
| `icon.svg` / `icon.png` / `icon.ico` | 应用图标。`icon.svg` 是源，另两个由 `npm run icon` 生成。 |
| `build-icons.mjs` | 从 `public/icon.svg` 渲染出 16/24/32/48/64/128/256 的 ICO 与 180px 触屏图标。 |

## 用到的环境变量

- `KN_PORT`：指定端口（默认 5180）；也可 `npm start -- --port 5181`。
- `KN_NO_OPEN=1`：只起服务、不开浏览器。
- `KN_BUILD=always|never|auto`：是否强制构建 / 跳过构建（默认 auto：源码比 `dist` 新才构建）。

## 日志与停止

- 日志：项目根目录 `.launcher/last-run.log`（装在只读位置时退回 `%LOCALAPPDATA%\\knowledge-nav`）。
- 停止：关闭任务栏里的「知识导航 · 本地服务」窗口；或在窗口里按 `Ctrl+C`。

## 桌面快捷方式

右键 `启动知识导航.vbs` → 发送到 → 桌面快捷方式，再把快捷方式属性 → 更改图标指到 `launcher/icon.ico`。
