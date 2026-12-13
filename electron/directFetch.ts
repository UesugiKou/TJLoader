/**
 * 直连请求桥核心：手动跟随重定向 + 内存 Cookie Jar。
 *
 * 与 Electron 解耦（不 import 'electron'），因此可用 vite-node 直接测试
 * （见 scripts/verify-electron-bridge.ts，用本地 HTTP 服务器验证
 * 重定向跟随与 Cookie 透传）。
 *
 * 生产用法（electron/main.ts）：白名单仅 *.tongji.edu.cn；
 * 主进程用 Node fetch 直接请求，不走网页版的 /__tjproxy__/ 代理。
 */

import { MemoryCookieJar } from './cookieJar';

export interface DirectFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  /** 文本请求体（登录 POST 的表单体是文本，无需二进制）。 */
  body?: string;
  /** 单跳超时毫秒，默认 60 秒（与应用的 LOGIN_TIMEOUT_MS 一致）。 */
  timeoutMs?: number;
  /** 最大重定向跳数，默认 10。 */
  maxRedirects?: number;
}

export interface DirectFetchResult {
  status: number;
  statusText: string;
  /** 响应头（不含 Set-Cookie 值；Cookie 只以条数返回）。 */
  headers: Record<string, string>;
  setCookieCount: number;
  body: string;
  finalUrl: string;
  redirectCount: number;
}

export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** 按 Cookie 名解析 `a=1; b=2` 形式的请求头（同名取后者）。 */
function parseCookieHeader(header: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) out.set(name, value);
  }
  return out;
}

/**
 * 合并显式 Cookie 头与 jar 的 Cookie：两者都保留，同名以显式传入的为准。
 * 显式头来自渲染层 jar / 持久化会话回种；jar 的是主进程直连链路实时收到的。
 * （此前显式头存在时 jar 的 Cookie 会被整条丢弃：回种旧会话时会丢掉主进程
 * jar 里的新鲜会话，且渲染层 jar 为空的 Electron 接线流程不受影响。）
 */
export function mergeCookieHeaders(explicitHeader: string | undefined, jarHeader: string | null): string | null {
  const merged = new Map<string, string>();
  if (jarHeader) {
    for (const [name, value] of parseCookieHeader(jarHeader)) merged.set(name, value);
  }
  if (explicitHeader) {
    for (const [name, value] of parseCookieHeader(explicitHeader)) merged.set(name, value);
  }
  if (merged.size === 0) return null;
  return [...merged.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}
export function isTongjiHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'tongji.edu.cn' || h.endsWith('.tongji.edu.cn');
}

export interface DirectFetcherConfig {
  /** 允许请求的域名判定函数（生产用 isTongjiHost；测试可传入其他判定）。 */
  isAllowedHost: (host: string) => boolean;
  /** 共用的 Cookie Jar（不传则新建一个）。 */
  jar?: MemoryCookieJar;
  /** fetch 实现（默认全局 fetch；测试可注入）。 */
  fetchImpl?: typeof fetch;
}

export type DirectFetchFn = (url: string, options?: DirectFetchOptions) => Promise<DirectFetchResult>;

/** 创建一个直连请求函数：手动跟随重定向，每跳收集 Set-Cookie、下一跳自动带 Cookie。 */
export function createDirectFetcher(config: DirectFetcherConfig): DirectFetchFn {
  const jar = config.jar ?? new MemoryCookieJar();
  const fetchImpl = config.fetchImpl ?? fetch;

  return async function directFetch(url: string, options: DirectFetchOptions = {}): Promise<DirectFetchResult> {
    const startUrl = new URL(url);
    if (!config.isAllowedHost(startUrl.hostname)) {
      throw new Error(`直连桥拒绝非白名单域名：${startUrl.hostname}`);
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

    let currentUrl = url;
    let method = (options.method ?? 'GET').toUpperCase();
    let body: string | undefined = options.body;
    let redirectCount = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      // 显式 Cookie 头与 jar 合并（同名显式优先），而非二选一；见 mergeCookieHeaders。
      const mergedCookie = mergeCookieHeaders(headers.Cookie ?? headers.cookie, jar.getCookieHeader(currentUrl));
      if (mergedCookie) {
        headers.Cookie = mergedCookie;
        delete headers.cookie;
      }

      const res = await fetchImpl(currentUrl, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      // 收集本跳的 Set-Cookie（undici 的 getSetCookie；无此方法时退化为单头）。
      const setCookies: string[] =
        typeof (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
          ? (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie') as string]
            : [];
      if (setCookies.length > 0) jar.ingest(setCookies, currentUrl);

      const location = res.headers.get('location');
      if (REDIRECT_STATUSES.has(res.status) && location && redirectCount < maxRedirects) {
        redirectCount += 1;
        const nextUrl = new URL(location, currentUrl).toString();
        if (!config.isAllowedHost(new URL(nextUrl).hostname)) {
          throw new Error(`重定向目标不在白名单内，拒绝：${new URL(nextUrl).hostname}`);
        }
        // 按浏览器行为：303 一律转 GET；301/302 的 POST 也转 GET；307/308 保持原方法与 body。
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
        }
        currentUrl = nextUrl;
        continue;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BODY_BYTES) {
        throw new Error(`响应体超过 ${MAX_BODY_BYTES} 字节上限，拒绝返回`);
      }
      const headersOut: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        headersOut[key] = value;
      });

      return {
        status: res.status,
        statusText: res.statusText,
        headers: headersOut,
        setCookieCount: setCookies.length,
        body: buf.toString('utf-8'),
        finalUrl: currentUrl,
        redirectCount,
      };
    }
  };
}
