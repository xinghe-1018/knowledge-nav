# e2e（M0 冒烟已就绪）

M0 提供 7 页路由冒烟用例（`smoke.spec.ts`），完整端到端用例在 M5 落地。

首次运行前安装浏览器：

```bash
npx playwright install chromium
```

然后：

```bash
npm run test:e2e
```

配置见 `playwright.config.ts`：会自动 `npm run dev` 起 5173 端口并复用已运行的开发服务器。
