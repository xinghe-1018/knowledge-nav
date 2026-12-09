// knowledge-nav 本地服务：静态托管 dist + 同源 LLM 代理（浏览器 CORS 兜底）。
// 只监听 127.0.0.1，第三方站点无法借用户浏览器烧密钥（OUTLINE §12.aa）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 默认端口。**必须保持稳定**：IndexedDB 按 origin（含端口）隔离，换端口 = 换一份本地学习数据。
 *  4173 是历史预览地址，用户既有数据存在这个 origin 下，不要随手改。 */
export const DEFAULT_PORT = 4173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function send(res, code, body, type) {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

async function proxy(req, res, url, prefix) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && !LOOPBACK_ORIGIN.test(origin)) {
    return send(res, 403, JSON.stringify({ error: 'origin not allowed' }), 'application/json');
  }
  const target = req.headers['x-kn-target'];
  if (typeof target !== 'string' || !/^https?:\/\//i.test(target)) {
    return send(res, 400, JSON.stringify({ error: 'missing x-kn-target' }), 'application/json');
  }
  const upstream = target.replace(/\/+$/, '') + url.pathname.slice(prefix.length) + url.search;
  const headers = {};
  for (const name of ['authorization', 'content-type', 'accept']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : req;
    const up = await fetch(upstream, {
      method: req.method,
      headers,
      body,
      signal: controller.signal,
      duplex: 'half',
    });
    res.writeHead(up.status, {
      'content-type': up.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    });
    if (up.body) {
      for await (const chunk of up.body) res.write(chunk);
    }
    res.end();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!res.headersSent) send(res, 502, JSON.stringify({ error: message }), 'application/json');
    else res.end();
  } finally {
    clearTimeout(timer);
  }
}

function serveStatic(req, res, url, distDir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'method not allowed', 'text/plain');
  }
  const rootDir = path.resolve(distDir);
  let file = path.resolve(rootDir, '.' + decodeURIComponent(url.pathname));
  if (file !== rootDir && !file.startsWith(rootDir + path.sep)) {
    return send(res, 403, 'forbidden', 'text/plain');
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // 无扩展名 = 前端路由，回退 index.html；有扩展名 = 真 404
    if (path.extname(url.pathname) !== '') return send(res, 404, 'not found', 'text/plain');
    file = path.join(rootDir, 'index.html');
  }
  if (!fs.existsSync(file)) {
    return send(res, 500, 'dist/index.html 不存在，请先构建', 'text/plain');
  }
  const ext = path.extname(file);
  const isAsset = url.pathname.startsWith('/assets/');
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/** 建一个请求处理器（静态 + 代理），便于测试与复用。 */
export function createHandler({ distDir }) {
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/__health' || url.pathname === '/llm-proxy/__health') {
      return send(res, 200, JSON.stringify({ ok: true, app: 'knowledge-nav' }), 'application/json');
    }
    if (url.pathname.startsWith('/llm-proxy/')) return void proxy(req, res, url, '/llm-proxy');
    return serveStatic(req, res, url, distDir);
  };
}

/** 启动服务；默认不换端口（换端口 = 换一份本地数据），需要顺延时显式传 tries。 */
export async function startServer({ root = process.cwd(), port = DEFAULT_PORT, distDir = path.join(root, 'dist'), tries = 1 } = {}) {
  const handler = createHandler({ distDir });
  const server = http.createServer(handler);
  const listen = (p) =>
    new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(p);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, '127.0.0.1');
    });
  let actualPort = port;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      actualPort = await listen(port + attempt);
      break;
    } catch (error) {
      if (error?.code !== 'EADDRINUSE' || attempt === tries - 1) throw error;
    }
  }
  return {
    port: actualPort,
    url: 'http://127.0.0.1:' + actualPort + '/',
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// 直接运行时：node launcher/serve.mjs [--port 4173]
const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argPort = Number(process.argv[process.argv.indexOf('--port') + 1]);
  const port = process.argv.includes('--port') && Number.isFinite(argPort) ? argPort : DEFAULT_PORT;
  const app = await startServer({ root: process.cwd(), port });
  console.log('[knowledge-nav] 服务已启动: ' + app.url + ' （Ctrl+C 停止）');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      await app.close();
      process.exit(0);
    });
  }
}
