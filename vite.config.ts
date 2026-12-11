import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import type { IncomingMessage } from 'node:http';
import type { Plugin, ProxyOptions } from 'vite';

/** 版本号单一来源：构建期从 package.json 读一次注入 __APP_VERSION__（M8.3）。 */
const PACKAGE_VERSION: string = (
  JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')) as { version: string }
).version;


/** '/llm-proxy/__health' 直接应答（dev 与 preview 都在 proxy 之前挂中间件）。 */
const knLocalProxyHealth: Plugin = {
  name: 'kn-local-proxy-health',
  configureServer(server) {
    server.middlewares.use('/llm-proxy/__health', (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use('/llm-proxy/__health', (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  },
};

/**
 * 打包守卫：public/ 目录会被整份拷进 dist，任何本机私有配置文件都可能被一起打进
 * 安装包 / 公开仓库。构建结束时扫掉 local-config.json 这类文件并告警（历史坑：里面带过 apiKey）。
 */
const knDistSecretGuard: Plugin = {
  name: 'kn-dist-secret-guard',
  closeBundle() {
    const outDir = fileURLToPath(new URL('./dist', import.meta.url));
    const banned = ['local-config.json'];
    for (const name of banned) {
      const file = fileURLToPath(new URL('./dist/' + name, import.meta.url));
      if (existsSync(file)) {
        rmSync(file, { force: true });
        this.warn(
          `[kn-dist-secret-guard] 已从 dist 移除 ${name}（public/ 下的本机配置不应进入发布产物；源文件：${outDir}）`,
        );
      }
    }
  },
};

/** 同源 LLM 代理：x-kn-target 头指定目标 base，仅本机来源可用（浏览器 CORS 兜底通道）。 */
const knLlmProxy: ProxyOptions = {
  target: 'http://127.0.0.1',
  changeOrigin: true,
  rewrite: (p) => p.replace(/^\/llm-proxy/, ''),
  // http-proxy 运行时支持 options.router（vite 的 ProxyOptions 类型未暴露），用 configure 注入。
  configure: (proxy) => {
    const opts = (proxy as unknown as { options: Record<string, unknown> }).options;
    opts.router = (req: IncomingMessage) => {
      const t = req.headers['x-kn-target'];
      return typeof t === 'string' && /^https?:\/\//.test(t) ? t : 'http://127.0.0.1';
    };
  },
};

export default defineConfig({
  // 版本号只写 package.json 一处；vitest 也走同一份 config，所以单测里也能读到真实版本。
  define: { __APP_VERSION__: JSON.stringify(PACKAGE_VERSION) },
  plugins: [react(), tailwindcss(), knLocalProxyHealth, knDistSecretGuard],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/llm-proxy': knLlmProxy },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: { '/llm-proxy': knLlmProxy },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // 按包拆 vendor：重库（elkjs / React Flow）独立成块，配合路由懒加载按需取用。
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return;
          if (id.includes('elkjs')) return 'elk';
          if (id.includes('@xyflow') || id.includes('reactflow') || id.includes('d3-') || id.includes('dagre')) return 'flow';
          if (id.includes('react-dom') || id.includes('react-router') || id.includes('scheduler') || id.includes('node_modules/react/')) return 'react';
          if (id.includes('dexie')) return 'dexie';
          if (id.includes('@ai-sdk') || id.includes('node_modules/ai/')) return 'ai';
          if (id.includes('zod')) return 'zod';
          return 'vendor';
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
});
