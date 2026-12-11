/**
 * 构建期注入的全局常量（M8.3）。
 * vite.config.ts 的 define 把 package.json.version 注入成 __APP_VERSION__（单一来源，升版本不用改两处）。
 * 这里只声明类型；运行时由 Vite（dev / build / vitest 共用同一份 config）替换成字符串字面量。
 */
declare const __APP_VERSION__: string;
