import { Capacitor, CapacitorHttp, HttpOptions, HttpResponse as CapHttpResponse } from '@capacitor/core';
import { StorageService } from './storage';
import { CookieStorageService } from './cookieStorage';
import { isKnownCampusDomain, isTrustedCampusHost } from './campusHost';
import { getElectronApi, isElectron } from '@/utils/electron';

export interface HttpResponse<T = any> {
  data: T;
  status: number;
  headers: Record<string, string>;
  rawHeaders?: Record<string, string | string[]>;
  url?: string;
  /** 直连桥（Electron / Node 直连）实际跟随的重定向跳数（fetch 分支不填）。 */
  redirectCount?: number;
}

export interface HttpRequestOptions extends Omit<RequestInit, 'body'> {
  headers?: Record<string, string>;
  params?: Record<string, string | number | boolean>;
  body?: any;
  /** 统一超时时间 (毫秒, 默认 15000, 范围 1000-60000) */
  timeout?: number;
  /** 原生建连超时 (毫秒, 覆盖 timeout) */
  connectTimeout?: number;
  /** 原生读取超时 (毫秒, 覆盖 timeout) */
  readTimeout?: number;
  /** 是否在非 2xx 状态码时直接抛出 HttpClientError（默认 false 保持兼容） */
  throwOnHttpError?: boolean;
  /** 是否禁用自动跟随 HTTP 重定向（原生 CapacitorHttp 支持） */
  disableRedirects?: boolean;
  /** 登录流程专用：跳过从 CookieStorageService 自动注入已存 Cookie（保留调用方显式传入的 Cookie 头） */
  skipStoredCookies?: boolean;
  /** 跳过为 1.tongji.edu.cn 的 /api/ 请求自动附带 X-Token（会话校验专用：
   * 校验应凭 Cookie 会话本身，缓存的 sessionid 可能已过期，带上它可能让
   * 服务端直接 401，把“API 会话过期”误判成“Cookie 会话失效”） */
  skipApiSession?: boolean;
  /** 'arraybuffer' 时 data 为 base64 字符串（二进制下载，如 PDF）。 */
  responseType?: 'arraybuffer';
}

export type HttpErrorCode =
  | 'INVALID_URL'
  | 'CLEARTEXT_BLOCKED'
  | 'UNTRUSTED_ORIGIN'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'PARSE_ERROR';

export class HttpClientError extends Error {
  readonly code: HttpErrorCode;
  readonly url: string;
  readonly status?: number;
  readonly cause?: unknown;
  readonly isRetryable: boolean;

  constructor(
    code: HttpErrorCode,
    message: string,
    url: string,
    options?: { status?: number; cause?: unknown; isRetryable?: boolean }
  ) {
    super(message);
    this.name = 'HttpClientError';
    this.code = code;
    this.url = url;
    this.status = options?.status;
    this.cause = options?.cause;
    this.isRetryable = options?.isRetryable ?? (code === 'TIMEOUT' || code === 'NETWORK_ERROR');
  }
}

const DEFAULT_TIMEOUT_MS = 15000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;

/**
 * 登录链专用超时（60 秒）。Web 端 fetch 用 redirect:'follow' 时，整条重定向链
 * 共用一个 AbortController 预算；经代理到同济单跳常 10 秒以上（POST 4 秒 +
 * loginSuccess 11 秒就满 15 秒），默认 15 秒必死。实测单跳可超 30 秒
 *（all.tongji.edu.cn 经 部署服务器 代理 /index.html 30 秒后 504），故放宽到
 * MAX_TIMEOUT_MS（60 秒）钳制上限。仅登录链（casLogin）显式传入；
 * 同步 /api/ 等其余请求保持 15 秒默认。
 */
export const LOGIN_TIMEOUT_MS = 60000;

/**
 * 对象/数组 body 未显式设 Content-Type 时补 `application/json`（纯函数，不改入参）。
 *
 * 背景（2026-12-12 真机考试同步 400）：Capacitor 原生层在无 Content-Type 时
 * 静默丢弃请求体（iOS CapacitorUrlRequest.setRequestBody 仅当 contentType
 * 非空才写 httpBody，Android CapacitorHttpUrlConnection 同样直接返回），
 * 服务端收到空 POST 返回 400。fetch / Electron 桥分支对对象 body 本就自动
 * 补 JSON 头并序列化，唯独原生分支漏了——考试接口是唯一传对象 body 的调用，
 * 故只有它中招。原生分支传对象 + JSON 头时由原生层做 JSON 序列化，
 * 不要在 JS 侧再 JSON.stringify（会双重编码）。
 *
 * 已有 Content-Type（不分大小写）不覆盖；字符串 / FormData / 无 body 原样
 * 返回——字符串 body 的类型不在此猜测，调用方须显式设（如登录链的表单头）。
 */
export function ensureJsonContentType(
  headers: Record<string, string>,
  body: unknown
): Record<string, string> {
  if (body === undefined || body === null || typeof body !== 'object') {
    return headers;
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    return headers;
  }
  const hasContentType = Object.keys(headers).some(
    (key) => key.toLowerCase() === 'content-type'
  );
  if (hasContentType) {
    return headers;
  }
  return { ...headers, 'Content-Type': 'application/json' };
}

/**
 * Web 端同源代理前缀。Web 版跑在浏览器里时，直接请求 *.tongji.edu.cn 会被
 * 浏览器同源策略拦掉（CORS），所以部署了反代的站点（见 nginx 配置）会把
 * /__tjproxy__/iam|one|all|host/<host>/... 转发到对应的 Tongji 域名，并在
 * 响应上改写 Set-Cookie 的 Domain/Path，让浏览器把会话存到本站域名下。
 * 仅 Web 端生效，原生端（CapacitorHttp 直连）不受影响。
 */
const WEB_PROXY_PREFIX = '/__tjproxy__';
const WEB_PROXY_HOST_MAP: Record<string, string> = {
  iam: 'iam.tongji.edu.cn',
  one: '1.tongji.edu.cn',
  all: 'all.tongji.edu.cn',
};
const WEB_PROXY_SEGMENT_BY_HOST: Record<string, string> = {
  'iam.tongji.edu.cn': 'iam',
  '1.tongji.edu.cn': 'one',
  'all.tongji.edu.cn': 'all',
};

/**
 * 是否运行在真实浏览器（含 Electron 渲染进程）。
 * Node / Electron 主进程 / vite-node 下没有 window.document。
 * 注意：vite-node 测试里 jsencrypt 垫片会把 window 设为 globalThis，但不设
 * document，所以必须同时校验 window.document 才算浏览器。
 *
 * 浏览器专属行为只在这里生效：
 * - fetch 禁止手动设置 Cookie 头（浏览器会抛错或静默丢弃），必须由浏览器
 *   凭 credentials:'include' 自动带 Cookie；
 * - 校内 URL 改写为本站同源代理路径（/​__tjproxy__/…），绕过浏览器 CORS。
 * Node 下恰好相反：fetch 允许手动 Cookie 头（会话全靠它），且没有可用的
 * web origin 做代理改写——改写出的相对路径 fetch 根本解析不了。
 * 2026-12-09 上海直连探针实测：不设防时 Node 下手动 Cookie 头被丢弃、
 * 校内 URL 被改写为 /__tjproxy__/ 后 Invalid URL，HttpClient 无法直连 Tongji。
 */
function isBrowserRuntime(): boolean {
  const g = globalThis as unknown as { window?: { document?: unknown } };
  return typeof g.window !== 'undefined' && typeof g.window.document !== 'undefined';
}

/**
 * 端侧直连 HTTP 客户端
 * 严格遵循端侧代理模式与网络信任边界：
 * 1. 网络安全对齐 network_security_config.xml：仅放行 *.tongji.edu.cn 的 HTTP 明文，其余域名强制 HTTPS。
 * 2. 凭证隔离：仅向 *.tongji.edu.cn 官方域名自动注入本地 Session Cookie，杜绝凭证外泄。
 * 3. 原生跨域穿透：在 Android / iOS 通过 CapacitorHttp（支持 connectTimeout / readTimeout）直连。
 * 4. 浏览器降级：Web 环境下基于 fetch + AbortController 实现统一超时控制与结构化错误处理。
 * 5. Electron 桌面端：渲染层存在 window.tjElectron 时，校内请求走主进程直连桥
 *    （Node fetch + 内存 Cookie Jar + 手动跟随重定向），不再改写为 /__tjproxy__/。
 *    桥返回的 { status, headers, body, finalUrl, redirectCount } 在此映射为
 *    HttpResponse；disableRedirects 时桥以 maxRedirects: 0 返回真实 3xx +
 *    Location，供 casLogin.followRedirectsManually 逐跳跟随。注意桥不回传
 *    Set-Cookie 值（只给条数），会话 Cookie 只活在主进程内存 Jar 里，
 *    渲染层 jar 在 Electron 下收不到 Set-Cookie——但后续同域请求仍由主进程
 *    Jar 自动带 Cookie，登录链不受影响；进程退出后会话丢失，需凭已保存凭证重登。
 */
export class HttpClient {
  /**
   * 1 系统 API 会话的 sessionid（由 TongjiApiSession 维护）。
   * 1 系统 SPA 的 /api/ 请求一律带 `X-Token: <sessionid>` 请求头；没有它 /api/ 接口返回 401。
   * 仅对 1.tongji.edu.cn 的 /api/ 路径附加，CAS 登录流程本身不受影响。
   */
  private static apiSessionId: string | null = null;

  /** 设置/清除 1 系统 API 会话的 sessionid（供 TongjiApiSession 调用）。 */
  static setApiSessionId(sessionId: string | null): void {
    this.apiSessionId = sessionId;
  }

  /**
   * 规范化超时毫秒数
   */
  private static normalizeTimeout(value?: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return DEFAULT_TIMEOUT_MS;
    }
    return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(value)));
  }

  /**
   * Web 端：把 Tongji 绝对 URL 改写为本站同源代理路径，避免浏览器 CORS 拦截。
   * 非 Tongji URL 或原生端原样返回。Node / Electron 主进程下同样原样返回：
   * 那里没有 web origin，改写出的相对路径 fetch 无法解析（2026-12-09 上海探针实测）。
   * 例：https://iam.tongji.edu.cn/idp/AuthnEngine?x=1
   *   -> /__tjproxy__/iam/idp/AuthnEngine?x=1
   */
  static rewriteCampusUrlForWebProxy(url: string): string {
    if (Capacitor.isNativePlatform()) return url;
    if (!isBrowserRuntime()) return url;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return url;
    }
    const host = parsed.hostname.toLowerCase();
    if (!isTrustedCampusHost(host)) return url;
    const segment = WEB_PROXY_SEGMENT_BY_HOST[host] ?? `host/${host}`;
    return `${WEB_PROXY_PREFIX}/${segment}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  /**
   * Web 端：把代理路径还原为原始 Tongji URL，供上层按真实地址做跳转/解析判断。
   * 例：/__tjproxy__/iam/idp/authcenter/ActionAuthChain
   *   -> https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain
   * 绝对 URL（含本站域名）同样处理；非代理路径原样返回。
   */
  static unrewriteProxyUrlToCampusUrl(url: string): string {
    if (!url || typeof url !== 'string') return url;
    const idx = url.indexOf(WEB_PROXY_PREFIX + '/');
    if (idx < 0) return url;
    const rest = url.slice(idx + WEB_PROXY_PREFIX.length + 1);
    const [segment, ...pathParts] = rest.split('/');
    const host = WEB_PROXY_HOST_MAP[segment] ??
      (segment === 'host' && pathParts.length > 0 ? pathParts.shift()! : null);
    if (!host) return url;
    const path = '/' + pathParts.join('/');
    return `https://${host}${path}`;
  }

  /**
   * 校验目标 URL 合法性与安全边界
   */
  private static validateAndParseUrl(url: string): { parsed: URL; isCampus: boolean } {
    if (!url || typeof url !== 'string') {
      throw new HttpClientError('INVALID_URL', '请求地址不能为空', String(url));
    }

    let parsed: URL;
    try {
      const trimmed = url.trim();
      const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
      parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    } catch (err) {
      throw new HttpClientError('INVALID_URL', `无效的请求地址: ${url}`, url, { cause: err });
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new HttpClientError(
        'INVALID_URL',
        `不支持的网络协议 "${parsed.protocol}"，仅允许 HTTP/HTTPS`,
        url
      );
    }

    const isCampus = isKnownCampusDomain(parsed.toString());

    // 严格保持 network_security_config.xml 策略：仅 *.tongji.edu.cn 允许 cleartext HTTP
    if (parsed.protocol === 'http:' && !isCampus) {
      throw new HttpClientError(
        'CLEARTEXT_BLOCKED',
        `安全策略已拦截非校内域名的 HTTP 明文请求 (${parsed.hostname})，请使用 HTTPS`,
        parsed.toString()
      );
    }

    return { parsed, isCampus };
  }

  /**
   * 根据目标 URL 自动获取对应的 Session Cookie
   * 安全边界：仅当目标域名严格属于 *.tongji.edu.cn 时才附带本地沙箱凭证。
   */
  private static async resolveCookiesForUrl(url: string, isCampus: boolean): Promise<string | null> {
    if (!isCampus) {
      return null;
    }

    const domain = CookieStorageService.extractDomainFromUrl(url);
    if (!isTrustedCampusHost(domain)) {
      return null;
    }

    try {
      const session = await CookieStorageService.getDomainSession(domain);
      if (session && session.cookies && Object.keys(session.cookies).length > 0) {
        return CookieStorageService.serializeCookies(session.cookies);
      }
    } catch (e) {
      console.warn('[HttpClient] 提取沙箱会话 Cookie 失败（保留本地缓存状态）:', e);
    }

    // 仅对教务主域与 CAS 域降级读取全局 auth_cookies，防止跨子域泄露
    if (domain === '1.tongji.edu.cn' || domain === 'ids.tongji.edu.cn') {
      try {
        const globalCookie = await StorageService.get<string>('auth_cookies');
        return globalCookie || null;
      } catch (e) {
        console.warn('[HttpClient] 读取全局 auth_cookies 失败:', e);
      }
    }

    return null;
  }

  /**
   * 格式化 URL 查询参数
   */
  private static appendQueryParams(
    parsedUrl: URL,
    params?: Record<string, string | number | boolean>
  ): string {
    if (!params || Object.keys(params).length === 0) {
      return parsedUrl.toString();
    }
    const urlObj = new URL(parsedUrl.toString());
    Object.entries(params).forEach(([key, val]) => {
      if (val !== undefined && val !== null) {
        urlObj.searchParams.set(key, String(val));
      }
    });
    return urlObj.toString();
  }

  /**
   * 将原生 CapacitorHttp 错误归一化为 HttpClientError
   */
  private static wrapNativeError(err: any, url: string, timeoutMs: number): HttpClientError {
    if (err instanceof HttpClientError) return err;
    const rawMsg = String(err?.message || err || '');
    const lower = rawMsg.toLowerCase();

    if (
      lower.includes('timeout') ||
      lower.includes('timed out') ||
      lower.includes('sockettimeout') ||
      lower.includes('nsurlerrortimedout')
    ) {
      return new HttpClientError(
        'TIMEOUT',
        `请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查校园网或 VPN 连接`,
        url,
        { cause: err, isRetryable: true }
      );
    }

    return new HttpClientError(
      'NETWORK_ERROR',
      `网络请求失败：${rawMsg || '无法连接到目标服务器'}`,
      url,
      { cause: err, isRetryable: true }
    );
  }

  /**
   * Electron 直连桥请求：把桥返回的 DirectFetchResult 映射为 HttpResponse。
   *
   * - 桥在主进程用 Node fetch + 内存 Cookie Jar，已手动跟随重定向（默认最多
   *   10 跳）；disableRedirects 时传 maxRedirects: 0，桥返回真实 3xx 与
   *   Location 头，供 casLogin.followRedirectsManually 逐跳跟随，与 Node 下
   *   redirect:'manual' 的语义一致；
   * - 桥的 body 恒为字符串，按 content-type 做与 fetch 分支相同的 JSON 解析
   *   （解析失败同样抛 PARSE_ERROR）；
   * - 桥不回传 Set-Cookie 值（headers 里没有 set-cookie），finalUrl 即桥跟随
   *   后的最终地址，直接作为 response.url 供分类器判定，无需反改写；
   * - 桥只接受字符串请求体：FormData 无法序列化，在此显式抛错，不静默丢弃。
   */
  private static async requestViaElectronBridge<T = any>(
    url: string,
    options: {
      method: string;
      headers: Record<string, string>;
      body?: any;
      timeoutMs: number;
      disableRedirects: boolean;
      throwOnHttpError: boolean;
    }
  ): Promise<HttpResponse<T>> {
    const api = getElectronApi();
    if (!api) {
      throw new HttpClientError(
        'NETWORK_ERROR',
        'Electron 直连桥不可用（window.tjElectron 不存在）',
        url,
        { isRetryable: false }
      );
    }

    const bridgeHeaders: Record<string, string> = { ...options.headers };
    let bridgeBody: string | undefined;
    if (
      options.body !== undefined &&
      options.body !== null &&
      options.method !== 'GET' &&
      options.method !== 'HEAD'
    ) {
      if (typeof options.body === 'string') {
        bridgeBody = options.body;
      } else if (options.body instanceof FormData) {
        throw new HttpClientError(
          'NETWORK_ERROR',
          'Electron 直连桥不支持 FormData 请求体',
          url,
          { isRetryable: false }
        );
      } else if (typeof options.body === 'object') {
        if (!bridgeHeaders['Content-Type'] && !bridgeHeaders['content-type']) {
          bridgeHeaders['Content-Type'] = 'application/json';
        }
        bridgeBody = JSON.stringify(options.body);
      } else {
        bridgeBody = String(options.body);
      }
    }

    let result: Awaited<ReturnType<typeof api.directFetch>>;
    try {
      result = await api.directFetch(url, {
        method: options.method,
        headers: bridgeHeaders,
        body: bridgeBody,
        timeoutMs: options.timeoutMs,
        maxRedirects: options.disableRedirects ? 0 : 10,
      });
    } catch (err: any) {
      const rawMsg = String(err?.message || err || '');
      const lower = rawMsg.toLowerCase();
      if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
        throw new HttpClientError(
          'TIMEOUT',
          `请求超时（超过 ${Math.round(options.timeoutMs / 1000)} 秒），请检查网络连接后重试`,
          url,
          { cause: err, isRetryable: true }
        );
      }
      throw new HttpClientError('NETWORK_ERROR', `网络请求失败：${rawMsg || '直连桥请求失败'}`, url, {
        cause: err,
        isRetryable: true,
      });
    }

    const resHeaders: Record<string, string> = {};
    const rawHeaders: Record<string, string | string[]> = {};
    Object.entries(result.headers || {}).forEach(([k, v]) => {
      const lowerKey = k.toLowerCase();
      resHeaders[lowerKey] = String(v);
      rawHeaders[lowerKey] = String(v);
    });

    let responseData: any;
    const contentType = resHeaders['content-type'] || '';
    if (contentType.includes('application/json')) {
      if (!result.body.trim()) {
        responseData = null;
      } else {
        try {
          responseData = JSON.parse(result.body);
        } catch (err) {
          throw new HttpClientError(
            'PARSE_ERROR',
            '响应声明为 JSON 格式，但内容无法解析（可能已被重定向至 CAS 登录页）',
            url,
            { status: result.status, cause: err, isRetryable: false }
          );
        }
      }
    } else {
      responseData = result.body;
    }

    if (options.throwOnHttpError && (result.status < 200 || result.status >= 300)) {
      throw new HttpClientError(
        'HTTP_ERROR',
        `服务器返回异常状态码 (${result.status})`,
        url,
        { status: result.status, isRetryable: result.status >= 500 }
      );
    }

    return {
      data: responseData as T,
      status: result.status,
      headers: resHeaders,
      rawHeaders,
      url: result.finalUrl || url,
      redirectCount: result.redirectCount,
    };
  }

  /**
   * 通用请求核心
   */
  static async request<T = any>(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    const { parsed, isCampus } = this.validateAndParseUrl(url);
    let finalUrl = this.appendQueryParams(parsed, options.params);
    const resolvedCookies = options.skipStoredCookies
      ? null
      : await this.resolveCookiesForUrl(finalUrl, isCampus);
    // Electron 直连桥用的必须是改写前的原始绝对 URL（桥只认 *.tongji.edu.cn）。
    const preRewriteUrl = finalUrl;
    // Web 端：把 Tongji 绝对 URL 改写为本站同源代理路径（/​__tjproxy__/…），
    // 否则浏览器会因 CORS 拦掉跨域请求；原生端用 CapacitorHttp 直连，不改写。
    // Electron 渲染层也是浏览器运行时，但有 window.tjElectron 时走直连桥，
    // 下面的桥分支会在改写后的 finalUrl 被使用前返回，故此处改写无影响。
    if (!Capacitor.isNativePlatform()) {
      finalUrl = this.rewriteCampusUrlForWebProxy(finalUrl);
    }

    const headers: Record<string, string> = {
      ...(options.headers || {}),
    };

    // 自动附带本地沙箱截获的 Cookie（仅限 *.tongji.edu.cn）
    if (isCampus && resolvedCookies && !headers['Cookie'] && !headers['cookie']) {
      headers['Cookie'] = resolvedCookies;
    }

    // 1 系统 /api/ 请求附带 X-Token（sessionid）。1 系统 SPA 的 axios 拦截器对所有
    // /api/ 请求都加此头；没有它接口返回 401。CAS 登录流程不走 /api/，不受影响。
    // 注意：web 端最终 URL 会被改写为 /__tjproxy__/one/api/...，故按原始 URL 判定。
    const isOneSystemApi =
      parsed.hostname.toLowerCase() === '1.tongji.edu.cn' &&
      parsed.pathname.startsWith('/api/');
    if (
      isOneSystemApi &&
      this.apiSessionId &&
      !options.skipApiSession &&
      !headers['X-Token'] &&
      !headers['x-token']
    ) {
      headers['X-Token'] = this.apiSessionId;
    }

    const method = (options.method || 'GET').toUpperCase();
    const timeoutMs = this.normalizeTimeout(options.timeout);
    const connectTimeout = this.normalizeTimeout(options.connectTimeout ?? timeoutMs);
    const readTimeout = this.normalizeTimeout(options.readTimeout ?? timeoutMs);

    // 0. Electron 桌面端：校内请求走主进程直连桥（优先于原生/fetch 分支；
    //    Electron 渲染层是浏览器运行时，isBrowserRuntime() 为 true，但有
    //    window.tjElectron 时桥优先，且不受 /__tjproxy__/ 改写影响）。
    //    非校内 URL 不走桥（桥白名单只认 *.tongji.edu.cn），继续走下面的 fetch 分支。
    if (isElectron() && isCampus) {
      return this.requestViaElectronBridge(preRewriteUrl, {
        method,
        headers,
        body: options.body,
        timeoutMs,
        disableRedirects: !!options.disableRedirects,
        throwOnHttpError: !!options.throwOnHttpError,
      });
    }

    // 1. 原生平台：通过 CapacitorHttp 原生插件处理（绕过浏览器 CORS 跨域限制）
    if (Capacitor.isNativePlatform()) {
      // 对象 body 必须带 Content-Type，否则原生层静默丢弃请求体（见
      // ensureJsonContentType 注释；2026-12-12 真机考试 400 即由此）。
      const nativeHeaders =
        method !== 'GET' && method !== 'HEAD'
          ? ensureJsonContentType(headers, options.body)
          : headers;
      const capOptions: HttpOptions = {
        url: finalUrl,
        method,
        headers: nativeHeaders,
        data: options.body,
        readTimeout,
        connectTimeout,
        disableRedirects: options.disableRedirects,
        ...(options.responseType ? { responseType: options.responseType } : {}),
      };

      try {
        const res: CapHttpResponse = await CapacitorHttp.request(capOptions);
        const resHeaders: Record<string, string> = {};
        const rawHeaders: Record<string, string | string[]> = {};
        if (res.headers) {
          Object.entries(res.headers).forEach(([k, v]) => {
            const lowerKey = k.toLowerCase();
            if (Array.isArray(v)) {
              const items = v.map((item) => String(item));
              rawHeaders[lowerKey] = items;
              resHeaders[lowerKey] = items.join(', ');
            } else {
              const strVal = String(v);
              rawHeaders[lowerKey] = strVal;
              resHeaders[lowerKey] = strVal;
            }
          });
        }

        if (options.throwOnHttpError && (res.status < 200 || res.status >= 300)) {
          throw new HttpClientError(
            'HTTP_ERROR',
            `服务器返回异常状态码 (${res.status})`,
            finalUrl,
            { status: res.status, isRetryable: res.status >= 500 }
          );
        }

        return {
          data: res.data as T,
          status: res.status,
          headers: resHeaders,
          rawHeaders,
          url: res.url || finalUrl,
        };
      } catch (err: any) {
        const wrapped = this.wrapNativeError(err, finalUrl, Math.max(connectTimeout, readTimeout));
        console.error('[HttpClient Native Error]', wrapped.code, wrapped.message, err);
        throw wrapped;
      }
    }

    // 2. Web 端预览降级：使用标准 fetch API + AbortController 超时控制
    const fetchHeaders = new Headers();
    Object.entries(headers).forEach(([key, val]) => {
      // 浏览器禁止通过 fetch 手动设置 Cookie 头，避免抛出异常或静默警告；
      // Node 下 fetch 允许手动 Cookie 头，且会话全靠它（无浏览器 Cookie 容器），
      // 所以只在浏览器里丢弃（2026-12-09 上海直连探针实测：无条件丢弃导致 Node 下登录链发不出会话）。
      if (key.toLowerCase() === 'cookie' && isBrowserRuntime()) return;
      fetchHeaders.set(key, val);
    });

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    // 联动外部传入的 AbortSignal（如有）
    const externalSignal = options.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    // Web 端：Chromium 对任何 redirect:'manual' 的 3xx 都返回 opaqueredirect
    //（status 0、空 headers、空 body），即使同源代理也读不到 Location，
    // 因此 disableRedirects 在 Web 端改为 'follow'，由上层按还原后的最终 response.url 判定结果；
    // 校内域名一律使用 credentials:'include'（忽略 skipStoredCookies），让浏览器自动携带并保存本站代理域会话 Cookie。
    // Node 下恰好相反：undici 的 redirect:'manual' 会返回真实 3xx（含 Location），
    // 只有这样 followRedirectsManually 才能逐跳收集 Set-Cookie；用 'follow' 时
    // 中间跳的 Set-Cookie 全被 fetch 内部消化，jar 永远缺 _idp_authn_lc_key 等
    // 会话 Cookie（2026-12-09 上海直连实测：入口链走完 jar 只有 SESSION，POST 只带 1 条 Cookie）。
    const fetchOptions: RequestInit = {
      method,
      headers: fetchHeaders,
      credentials:
        options.credentials ||
        (isCampus ? 'include' : options.skipStoredCookies ? 'omit' : 'same-origin'),
      redirect: options.disableRedirects ? (isBrowserRuntime() ? 'follow' : 'manual') : options.redirect,
      signal: controller.signal,
    };

    if (options.body !== undefined && options.body !== null && method !== 'GET' && method !== 'HEAD') {
      if (typeof options.body === 'object' && !(options.body instanceof FormData)) {
        if (!fetchHeaders.has('Content-Type')) {
          fetchHeaders.set('Content-Type', 'application/json');
        }
        fetchOptions.body = JSON.stringify(options.body);
      } else {
        fetchOptions.body = options.body;
      }
    }

    let response: Response;
    try {
      response = await fetch(finalUrl, fetchOptions);
    } catch (err: any) {
      if (timedOut) {
        throw new HttpClientError(
          'TIMEOUT',
          `请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接后重试`,
          finalUrl,
          { cause: err, isRetryable: true }
        );
      }
      throw new HttpClientError(
        'NETWORK_ERROR',
        `网络请求失败：${err?.message || '无法连接到目标服务器（可能受浏览器 CORS 限制）'}`,
        finalUrl,
        { cause: err, isRetryable: true }
      );
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    let responseData: any;
    const contentType = response.headers.get('content-type') || '';
    if (options.responseType === 'arraybuffer') {
      const buf = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buf.length; i += 0x8000) {
        binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      }
      responseData = btoa(binary);
    }
    const rawText = options.responseType === 'arraybuffer' ? '' : await response.text();
    if (contentType.includes('application/json')) {
      if (!rawText.trim()) {
        responseData = null;
      } else {
        try {
          responseData = JSON.parse(rawText);
        } catch (err) {
          throw new HttpClientError(
            'PARSE_ERROR',
            '响应声明为 JSON 格式，但内容无法解析（可能已被重定向至 CAS 登录页）',
            finalUrl,
            { status: response.status, cause: err, isRetryable: false }
          );
        }
      }
    } else if (options.responseType !== 'arraybuffer') {
      responseData = rawText;
    }

    const resHeaders: Record<string, string> = {};
    const rawHeaders: Record<string, string | string[]> = {};
    response.headers.forEach((val, key) => {
      const lowerKey = key.toLowerCase();
      resHeaders[lowerKey] = val;
      rawHeaders[lowerKey] = val;
    });
    // Web 端：nginx 会把跨域重定向的 Location 改写为本站同源代理路径
    // （否则浏览器对跨域重定向返回 opaqueredirect，读不到 Location），
    // 这里再还原为真实 Tongji 地址，让上层按真实地址做跳转/判定。
    if (resHeaders.location) {
      const restored = this.unrewriteProxyUrlToCampusUrl(resHeaders.location);
      resHeaders.location = restored;
      rawHeaders.location = restored;
    }
    const getSetCookie = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof getSetCookie === 'function') {
      const setCookies = getSetCookie.call(response.headers);
      if (Array.isArray(setCookies) && setCookies.length > 0) {
        rawHeaders['set-cookie'] = setCookies;
      }
    }

    if (options.throwOnHttpError && (response.status < 200 || response.status >= 300)) {
      throw new HttpClientError(
        'HTTP_ERROR',
        `服务器返回异常状态码 (${response.status})`,
        finalUrl,
        { status: response.status, isRetryable: response.status >= 500 }
      );
    }

    return {
      data: responseData as T,
      status: response.status,
      headers: resHeaders,
      rawHeaders,
      url: this.unrewriteProxyUrlToCampusUrl(response.url || finalUrl),
    };
  }

  static get<T = any>(
    url: string,
    params?: Record<string, string | number | boolean>,
    headers?: Record<string, string>,
    timeout?: number
  ): Promise<HttpResponse<T>> {
    return this.request<T>(url, { method: 'GET', params, headers, timeout });
  }

  static post<T = any>(
    url: string,
    body?: any,
    headers?: Record<string, string>,
    timeout?: number
  ): Promise<HttpResponse<T>> {
    return this.request<T>(url, {
      method: 'POST',
      headers,
      body,
      timeout,
    });
  }
}
