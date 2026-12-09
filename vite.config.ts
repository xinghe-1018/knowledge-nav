import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import type { IncomingMessage } from 'node:http';
import type { Plugin, ProxyOptions } from 'vite';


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
  plugins: [react(), tailwindcss(), knLocalProxyHealth],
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
