/** id 生成：优先 Web Crypto，降级到时间戳+随机串（纯前端、无后端）。 */
export function newId(prefix?: string): string {
  const uuid = randomUuid();
  return prefix ? `${prefix}-${uuid}` : uuid;
}

function randomUuid(): string {
  const c: Crypto | undefined = typeof globalThis.crypto === 'undefined' ? undefined : globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();

  // 极旧浏览器兜底：非密码学随机，仅用于本地对象 id。
  const rand = (): string => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${rand()}${rand()}-${rand()}-${rand()}-${rand()}-${rand()}${rand()}${rand()}`;
}
