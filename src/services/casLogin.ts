import { Capacitor, CapacitorCookies } from '@capacitor/core';
import JSEncrypt from 'jsencrypt';
import { HttpClient, HttpClientError, LOGIN_TIMEOUT_MS } from './http';
import { CredentialsService } from './credentials';
import { CookieStorageService } from './cookieStorage';
import { TONGJI1_ENDPOINTS } from '../parsers/tongji1';
import { isKnownCampusDomain, isTrustedCampusHost, upgradeHttpToHttpsForCampus } from './campusHost';
import { logger, redactLogMessage } from './logger';
import type { CampusSyncResult } from './campusSync';

export type CasLoginStatus =
  | 'success'
  | 'needs_captcha'
  | 'needs_mfa'
  | 'no_credentials'
  | 'web_unsupported'
  | 'failed';

export interface CasLoginResult {
  status: CasLoginStatus;
  message: string;
  domains?: string[];
  syncResult?: CampusSyncResult;
}

export interface ParsedSetCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  expires?: string;
  maxAge?: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
  isExpired: boolean;
}

export interface ParsedIamLoginPage {
  baseUrl: string;
  actionUrl: string;
  authnLcKey: string;
  entityId: string;
  fields: Record<string, string>;
  captchaRequired: boolean;
  cryptJsUrl: string;
}

export type AuthnEngineOutcome =
  | { status: 'authenticated' }
  | { status: 'needs_captcha'; message: string }
  | { status: 'needs_mfa'; view: string; message: string };

const PORTAL_ENTRY_URL = 'https://all.tongji.edu.cn';
const IAM_LOGIN_BASE_URL = 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain';
/** 一网通办在 IAM 的 entityId（登录入口的 service 标识，由入口跳转 URL 里的 entityId 确认）。 */
const IAM_ENTITY_ID_ALL = 'SYS20230075';

/** 登录诊断：记录最近一次登录每一步的 HTTP 状态与 Cookie 捕获情况，供真机截图定位。
 * 真机上三种报错轮换出现（POST 被拒 / 抓不到 1.tongji.edu.cn 会话 / 登录页未返回会话），
 * 靠猜无法定位，必须看到每一步响应头里到底有没有 Set-Cookie、jar 里实际进了几条。
 * 只记元数据（URL、状态码、Cookie 名与个数），不记 Cookie 值与密码。 */
export interface CasLoginDiagEntry {
  step: string;
  detail: string;
}
const lastLoginDiagnostics: CasLoginDiagEntry[] = [];
function recordLoginDiag(step: string, detail: string): void {
  lastLoginDiagnostics.push({ step, detail });
  if (lastLoginDiagnostics.length > 40) lastLoginDiagnostics.shift();
  // 同步写入统一运行日志：运行日志已取代按模块分的诊断卡片，是唯一的日志视图。
  logger.info(`[登录/${step}] ${detail}`);
}
export function getLastLoginDiagnosticsText(): string {
  if (lastLoginDiagnostics.length === 0) return '暂无登录诊断记录（尚未发起过登录）。';
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const lines = lastLoginDiagnostics.map((e) => `[${e.step}] ${e.detail}`);
  return `登录诊断（${now}，最近一次登录）\n${lines.join('\n')}`;
}
function jarSummary(jar: SessionCookieJar): string {
  const maps = jar.getDomainCookieMaps();
  const parts = Object.entries(maps).map(([d, m]) => `${d}:${Object.keys(m).join(',') || '(空)'}`);
  return parts.length > 0 ? parts.join(' | ') : '(jar 为空)';
}
function headerSetCookieSummary(headers: Record<string, string | string[] | undefined>): string {
  const v = (headers as Record<string, unknown>)['set-cookie'];
  if (Array.isArray(v)) return `Set-Cookie×${v.length}`;
  if (typeof v === 'string' && v.trim()) return 'Set-Cookie=有';
  return 'Set-Cookie=无';
}

/** 生成 fresh authnLcKey（UUID v4）。桌面端验证过：服务端接受客户端生成的 fresh UUID。 */
export function generateAuthnLcKey(): string {
  const c = (globalThis as any).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // 兜底：手动生成 UUID v4
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
const DEFAULT_CRYPT_JS_URL = 'https://iam.tongji.edu.cn/idp/themes/default/js/main/crypt.js';
const WORKBENCH_URL = 'https://1.tongji.edu.cn/workbench';
/** 1 系统 SSO 登录入口：GET 后 302 到 IAM OAuth2 授权（client_id=SYS20230001），
 * IAM 凭已有会话发授权码回跳本接口，1 系统据此下发自有会话 Cookie。
 * 工作台 GET 不下发 1 系统会话 Cookie，/api/（含 getSessionUser）只认 1 系统会话，
 * 所以必须走这个入口建会，否则 getSessionUser 永远 401。 */
const ONE_SYSTEM_SSO_LOGIN_IN_URL = 'https://1.tongji.edu.cn/api/ssoservice/system/loginIn';
/** 验证码检查接口：POST，体为 j_username、j_authMethodID（=1，密码登录）、
 * spAuthChainCode（已填 32 字符常量）。响应为裸 JSON 布尔值：false=无需验证码，
 * true=需要验证码。结果受 chain code 与用户名有效性影响，必须带已填的 chain code 再测。 */
const DISPLAY_VERIFICATION_CODE_URL = 'https://iam.tongji.edu.cn/idp/displayVerificationCode.do';
/** 预认证 XHR 地址基：POST，URL 只带 authnLcKey 一个查询参数（无 entityId），
 * 体为 6 字段序列化形态（j_password 原文密文）。响应 200 JSON，键 loginFailed。 */
const ACTION_AUTH_CHAIN_XHR_BASE_URL = 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain';
/** 1 系统 SSO token 换 sessionid 接口：POST，JSON 体 {uid, token, ts}
 *（取自 loginIn 落到的 ssologin URL 查询参数），Content-Type: application/json。
 * 响应 {code:200, data:{sessionid, uid, ...}}。只凭 loginIn 的 JSESSIONID 调
 * getSessionUser 会 401，因为 API 会话尚未建立——必须先走这一步。 */
const SESSION_LOGIN_URL = 'https://1.tongji.edu.cn/api/sessionservice/session/login';
const LOGIN_DOMAINS = ['iam.tongji.edu.cn', 'all.tongji.edu.cn', '1.tongji.edu.cn'] as const;
const MAX_REDIRECT_HOPS = 12;

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseTagAttributes(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagText)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

/**
 * 拆分可能合并成单个逗号分隔字符串的 Set-Cookie 头部。
 * 状态机正确识别引号与 Expires=Thu, 01 Jan 1970 00:00:00 GMT 内的逗号，避免误切。
 */
export function splitCombinedSetCookieHeader(raw: string): string[] {
  if (!raw || typeof raw !== 'string') return [];

  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  let inExpires = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;

    if (ch === ';') {
      inExpires = false;
      const afterSemi = raw.slice(i + 1);
      if (/^\s*expires\s*=/i.test(afterSemi)) {
        inExpires = true;
      }
      continue;
    }

    if (ch === ',') {
      if (inExpires) {
        // HTTP-date 中仅星期缩写后有一个逗号（如 "Thu, 01 Jan..."），消费后关闭标记
        inExpires = false;
        continue;
      }
      const remaining = raw.slice(i + 1);
      if (/^\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+\s*=/.test(remaining)) {
        const piece = raw.slice(start, i).trim();
        if (piece) parts.push(piece);
        start = i + 1;
      }
    }
  }

  const tail = raw.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * 解析单条或多条 Set-Cookie 响应头（兼容 CapacitorHttp 数组或逗号合并字符串）
 */
export function parseSetCookieHeaders(
  headerValue: string | string[] | undefined | null,
  fallbackDomain = ''
): ParsedSetCookie[] {
  if (!headerValue) return [];

  const rawItems: string[] = [];
  if (Array.isArray(headerValue)) {
    for (const entry of headerValue) {
      if (typeof entry === 'string' && entry.trim()) {
        rawItems.push(...splitCombinedSetCookieHeader(entry));
      }
    }
  } else if (typeof headerValue === 'string' && headerValue.trim()) {
    rawItems.push(...splitCombinedSetCookieHeader(headerValue));
  }

  const parsed: ParsedSetCookie[] = [];
  const normalizedFallback = fallbackDomain.trim().toLowerCase().replace(/^\./, '');

  for (const item of rawItems) {
    const segments = item.split(';').map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) continue;

    const first = segments[0];
    const eqIdx = first.indexOf('=');
    if (eqIdx <= 0) continue;

    const name = first.slice(0, eqIdx).trim();
    const value = first.slice(eqIdx + 1).trim();
    if (!name) continue;

    let domain = normalizedFallback;
    let hostOnly = true;
    let path = '/';
    let expires: string | undefined;
    let maxAge: number | undefined;
    let httpOnly = false;
    let secure = false;
    let sameSite: string | undefined;

    for (let i = 1; i < segments.length; i++) {
      const attr = segments[i];
      const attrEq = attr.indexOf('=');
      const attrKey = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
      const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : '';

      switch (attrKey) {
        case 'domain':
          if (attrVal) {
            domain = attrVal.toLowerCase().replace(/^\./, '');
            hostOnly = false;
          }
          break;
        case 'path':
          if (attrVal && attrVal.startsWith('/')) {
            path = attrVal;
          }
          break;
        case 'expires':
          if (attrVal) expires = attrVal;
          break;
        case 'max-age': {
          const parsedMaxAge = Number(attrVal);
          if (Number.isFinite(parsedMaxAge)) {
            maxAge = parsedMaxAge;
          }
          break;
        }
        case 'httponly':
          httpOnly = true;
          break;
        case 'secure':
          secure = true;
          break;
        case 'samesite':
          if (attrVal) sameSite = attrVal;
          break;
      }
    }

    let isExpired = false;
    if (maxAge !== undefined && maxAge <= 0) {
      isExpired = true;
    } else if (expires) {
      const expTs = Date.parse(expires);
      if (Number.isFinite(expTs) && expTs <= Date.now()) {
        isExpired = true;
      }
    }

    parsed.push({
      name,
      value,
      domain,
      hostOnly,
      path,
      expires,
      maxAge,
      httpOnly,
      secure,
      sameSite,
      isExpired,
    });
  }

  return parsed;
}

/**
 * 按当前时间判断一条 Cookie 是否已过期（B 块）。
 *
 * 只看解析时算出的 isExpired 不够：Cookie 在 jar 里放着也会过期（登录流程
 * 有多步、耗时不定），读取/发出时必须按 expires 相对当前时间重算，否则
 * 已过期的 Cookie 会被继续发出。会话 Cookie（无 expires、无 maxAge）永不
 * 过期；无法解析的 Expires 不误判为过期。
 */
export function isCookieExpiredNow(
  cookie: { expires?: string; maxAge?: number; isExpired?: boolean },
  nowMs: number = Date.now()
): boolean {
  if (cookie.isExpired) return true;
  if (cookie.maxAge !== undefined && cookie.maxAge <= 0) return true;
  if (cookie.expires) {
    const expTs = Date.parse(cookie.expires);
    if (Number.isFinite(expTs) && expTs <= nowMs) return true;
  }
  return false;
}

/**
 * 内存会话 Cookie 容器：按域名与路径隔离并收集重定向链路中的 Set-Cookie
 */
export class SessionCookieJar {
  private readonly store = new Map<string, ParsedSetCookie>();

  ingestHeaders(
    headers: Record<string, string>,
    rawHeaders: Record<string, string | string[]> | undefined,
    requestUrl: string
  ): void {
    const rawSetCookie =
      rawHeaders?.['set-cookie'] ?? headers['set-cookie'] ?? headers['Set-Cookie'];
    if (!rawSetCookie) return;

    const fallbackDomain = CookieStorageService.extractDomainFromUrl(requestUrl);
    const parsedCookies = parseSetCookieHeaders(rawSetCookie, fallbackDomain);

    for (const cookie of parsedCookies) {
      if (!cookie.domain || !isTrustedCampusHost(cookie.domain)) {
        continue;
      }
      const key = `${cookie.domain}\0${cookie.path}\0${cookie.name}`;
      if (isCookieExpiredNow(cookie)) {
        this.store.delete(key);
      } else {
        this.store.set(key, cookie);
      }
    }
  }

  /** 直接放入一条 Cookie（用于从原生 Cookie 容器回捕的场景） */
  put(cookie: ParsedSetCookie): void {
    if (!cookie.domain || !isTrustedCampusHost(cookie.domain)) return;
    const key = `${cookie.domain}\0${cookie.path}\0${cookie.name}`;
    if (isCookieExpiredNow(cookie)) {
      this.store.delete(key);
    } else {
      this.store.set(key, cookie);
    }
  }

  private matchesUrl(cookie: ParsedSetCookie, hostname: string, pathname: string): boolean {
    if (cookie.hostOnly) {
      if (hostname !== cookie.domain) return false;
    } else {
      if (hostname !== cookie.domain && !hostname.endsWith(`.${cookie.domain}`)) {
        return false;
      }
    }

    if (cookie.path === '/') return true;
    if (pathname === cookie.path) return true;
    const prefix = cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`;
    return pathname.startsWith(prefix);
  }

  getCookieHeaderForUrl(url: string): string {
    try {
      const parsed = new URL(url);
      const hostname = parsed.hostname.toLowerCase();
      if (!isTrustedCampusHost(hostname)) return '';
      const pathname = parsed.pathname || '/';

      const matched = Array.from(this.store.values())
        .filter((c) => !isCookieExpiredNow(c) && this.matchesUrl(c, hostname, pathname))
        .sort((a, b) => b.path.length - a.path.length);

      const seenNames = new Set<string>();
      const pairs: string[] = [];
      for (const cookie of matched) {
        if (seenNames.has(cookie.name)) continue;
        seenNames.add(cookie.name);
        pairs.push(`${cookie.name}=${cookie.value}`);
      }
      return pairs.join('; ');
    } catch {
      return '';
    }
  }

  getDomainCookieEntries(domain: string): ParsedSetCookie[] {
    const normalized = domain.trim().toLowerCase().replace(/^\./, '');
    return Array.from(this.store.values()).filter(
      (c) => !isCookieExpiredNow(c) && c.domain === normalized
    );
  }

  getDomainCookieMaps(): Record<string, Record<string, string>> {
    const result: Record<string, Record<string, string>> = {};
    for (const cookie of this.store.values()) {
      if (isCookieExpiredNow(cookie)) continue;
      if (!result[cookie.domain]) {
        result[cookie.domain] = {};
      }
      result[cookie.domain][cookie.name] = cookie.value;
    }
    return result;
  }
}

/**
 * 解析 IAM 登录页 HTML（#authen1Form、隐藏字段、验证码可见状态与 crypt.js 地址）
 */
export function parseIamLoginPage(html: string, pageUrl: string): ParsedIamLoginPage {
  if (!html || typeof html !== 'string') {
    throw new Error('IAM 登录页响应为空');
  }

  if (html.includes('无登录认证用户信息')) {
    throw new Error('统一身份认证页面返回“无登录认证用户信息”，已清除旧会话，请重试');
  }

  const baseMatch = html.match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const baseHref = decodeHtmlEntities(baseMatch?.[1] ?? baseMatch?.[2] ?? baseMatch?.[3] ?? '');
  let baseUrl = pageUrl;
  try {
    baseUrl = baseHref ? new URL(baseHref, pageUrl).toString() : pageUrl;
  } catch {
    baseUrl = pageUrl;
  }

  let formInnerHtml = '';
  const authenFormMatch = html.match(
    /<form\b[^>]*\bid\s*=\s*(?:"authen1Form"|'authen1Form'|authen1Form\b)[^>]*>([\s\S]*?)<\/form>/i
  );
  if (authenFormMatch) {
    formInnerHtml = authenFormMatch[1];
  } else {
    const allForms = Array.from(html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi));
    const loginForm = allForms.find(
      (m) => m[1].includes('j_username') && m[1].includes('j_password')
    );
    if (loginForm) {
      formInnerHtml = loginForm[1];
    }
  }

  if (!formInnerHtml) {
    throw new Error('未能从 IAM 页面识别主登录表单 (#authen1Form)');
  }

  const fields: Record<string, string> = {};
  const inputTags = formInnerHtml.match(/<input\b[^>]*>/gi) || [];
  for (const tag of inputTags) {
    const attrs = parseTagAttributes(tag);
    if (attrs.name) {
      fields[attrs.name] = attrs.value ?? '';
    }
  }

  let parsedPageUrl: URL;
  try {
    parsedPageUrl = new URL(pageUrl);
  } catch {
    throw new Error(`无效的 IAM 登录页地址: ${pageUrl}`);
  }

  const authnLcKey = (fields.authnLcKey || parsedPageUrl.searchParams.get('authnLcKey') || '').trim();
  const entityId = (fields.entityId || parsedPageUrl.searchParams.get('entityId') || '').trim();
  if (!authnLcKey || !entityId) {
    throw new Error('未能从 IAM 登录页提取 authnLcKey 或 entityId');
  }

  fields.authnLcKey = authnLcKey;
  fields.entityId = entityId;
  if (!('op' in fields) || !fields.op) fields.op = 'login';
  if (!('spAuthChainCode' in fields)) fields.spAuthChainCode = '';
  // spAuthChainCode：#authen1Form 里的 input 原值为空，真正的值由登录页内联脚本
  // 在加载后填入（32 字符十六进制常量，页面 JS 写死）。表单体与预认证 XHR 都要
  // 带这个已填的值，空值提交会被服务端拒绝。提取失败时保留表单原值（空），
  // 由 submitAuthnEngineLogin 在预认证前做 32 字符校验并 fail-fast。
  try {
    fields.spAuthChainCode = extractSpAuthChainCode(html);
  } catch {
    // 提取失败不阻塞解析；调用方校验后会给出明确错误
  }

  const baseOrigin = new URL(baseUrl).origin;
  const actionUrlObj = new URL('/idp/AuthnEngine', baseOrigin);
  actionUrlObj.searchParams.set(
    'currentAuth',
    'urn_oasis_names_tc_SAML_2.0_ac_classes_BAMUsernamePassword'
  );
  actionUrlObj.searchParams.set('authnLcKey', authnLcKey);
  actionUrlObj.searchParams.set('entityId', entityId);

  // 检查 #yzm1Bar：默认 style="display:none"，若存在且未隐藏则说明需要验证码
  let captchaRequired = false;
  const yzmMatch = html.match(
    /<([a-zA-Z0-9]+)\b[^>]*\bid\s*=\s*(?:"yzm1Bar"|'yzm1Bar'|yzm1Bar\b)[^>]*>/i
  );
  if (yzmMatch) {
    const attrs = parseTagAttributes(yzmMatch[0]);
    const style = (attrs.style || '').toLowerCase();
    const isHidden = /display\s*:\s*none/i.test(style) || 'hidden' in attrs;
    captchaRequired = !isHidden;
  }

  let cryptJsUrl = DEFAULT_CRYPT_JS_URL;
  const cryptMatch = html.match(
    /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*crypt\.js[^"]*)"|'([^']*crypt\.js[^']*)')/i
  );
  const rawCryptSrc = cryptMatch?.[1] ?? cryptMatch?.[2];
  if (rawCryptSrc) {
    try {
      const resolved = new URL(decodeHtmlEntities(rawCryptSrc), baseUrl).toString();
      if (isKnownCampusDomain(resolved)) {
        cryptJsUrl = resolved;
      }
    } catch {
      // 保留默认官方地址
    }
  }

  return {
    baseUrl,
    actionUrl: actionUrlObj.toString(),
    authnLcKey,
    entityId,
    fields,
    captchaRequired,
    cryptJsUrl,
  };
}

/**
 * 从 IAM 登录页 HTML 提取 spAuthChainCode（32 位 hex 常量）。
 *
 * 来源（2026-12-09 上海探针实测）：登录页内联脚本 #5 写死的常量
 * `$("#spAuthChainCode1").val('<32-hex>')`，不是 getLoginPageData 响应
 * （其 data 为空数组）。同一常量也预填在 authen4Form 的 spAuthChainCode24
 * 输入框中。两次全新会话（不同 authnLcKey）值完全相同，不随会话变化。
 * 注意勿取微信方式的 spAuthChainCode12（另一常量）。
 * 运行时从登录页提取，绝不把字面量硬编码进业务代码。
 */
export function extractSpAuthChainCode(html: string): string {
  if (!html || typeof html !== 'string') {
    throw new Error('登录页 HTML 为空，无法提取 spAuthChainCode');
  }
  // 优先：内联脚本 $("#spAuthChainCode1").val('<32-hex>')（方法 1，密码登录）
  const scriptMatch = html.match(
    /\$\("#spAuthChainCode1"\)\s*\.val\(\s*['"]([0-9a-fA-F]{32})['"]\s*\)/
  );
  if (scriptMatch?.[1]) return scriptMatch[1];
  // 其次：authen4Form 的 spAuthChainCode24 输入框预填值（与方法 1 同一常量）
  const inputTags = html.match(/<input\b[^>]*>/gi) || [];
  for (const tag of inputTags) {
    const attrs = parseTagAttributes(tag);
    const name = (attrs.name || '').toLowerCase();
    const id = (attrs.id || '').toLowerCase();
    if (
      (name === 'spauthchaincode24' || id === 'spauthchaincode24') &&
      /^[0-9a-fA-F]{32}$/.test(attrs.value || '')
    ) {
      return attrs.value;
    }
  }
  // 再次：内联脚本 $("#spAuthChainCode"+authMethodIDs).val('<32-hex>')
  //（authMethodIDs=1 时即方法 1 的值）
  const concatMatch = html.match(
    /\$\("#spAuthChainCode"\s*\+\s*authMethodIDs\)\s*\.val\(\s*['"]([0-9a-fA-F]{32})['"]\s*\)/
  );
  if (concatMatch?.[1]) return concatMatch[1];
  throw new Error('未能从 IAM 登录页提取 spAuthChainCode（页面结构可能已变化）');
}

/**
 * 剥离 JS 注释（保留字符串与模板字面量内的内容），防止命中被注释掉的 setPublicKey
 */
function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const inner = source[i];
        out += inner;
        if (inner === '\\' && i + 1 < len) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (inner === quote) break;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function unescapeJsStringLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\');
}

/**
 * 从 crypt.js 提取未被注释掉的 setPublicKey(...) 参数作为 RSA 公钥；失败时明确抛错，绝不猜或兜底
 */
export function extractRsaPublicKeyFromCryptJs(scriptContent: string): string {
  if (!scriptContent || typeof scriptContent !== 'string') {
    throw new Error('crypt.js 内容为空，无法提取 RSA 公钥');
  }

  const stripped = stripJsComments(scriptContent);

  const directCallMatch = stripped.match(
    /\.?setPublicKey\s*\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)\s*\)/
  );
  let keyCandidate =
    directCallMatch?.[1] ?? directCallMatch?.[2] ?? directCallMatch?.[3] ?? '';

  if (!keyCandidate) {
    const varCallMatch = stripped.match(/\.?setPublicKey\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/);
    if (varCallMatch) {
      const varName = escapeRegExp(varCallMatch[1]);
      const varAssignRegex = new RegExp(
        `(?:var|let|const)?\\s*${varName}\\s*=\\s*(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)'|\`((?:\\\\.|[^\`\\\\])*)\`)`
      );
      const assignMatch = stripped.match(varAssignRegex);
      keyCandidate = assignMatch?.[1] ?? assignMatch?.[2] ?? assignMatch?.[3] ?? '';
    }
  }

  const normalizedKey = unescapeJsStringLiteral(keyCandidate).trim();
  if (!normalizedKey || normalizedKey.length < 64) {
    throw new Error('未能从 crypt.js 提取有效的未注释 RSA 公钥 (setPublicKey)');
  }

  return normalizedKey;
}

/**
 * 使用与 IAM 登录页相同的 JSEncrypt（PKCS#1 v1.5）加密密码
 */
export function encryptPasswordWithRsa(plainPassword: string, publicKey: string): string {
  if (!plainPassword) {
    throw new Error('待加密密码不能为空');
  }
  if (!publicKey) {
    throw new Error('RSA 公钥不能为空');
  }

  const encryptor = new JSEncrypt();
  encryptor.setPublicKey(publicKey);
  const encrypted = encryptor.encrypt(plainPassword);
  if (!encrypted || typeof encrypted !== 'string') {
    throw new Error('RSA 密码加密失败');
  }
  // JSEncrypt 的 Base64 输出缺尾部 `=` 填充：1024 位密钥的密文是 128 字节，
  // 标准 Base64 应为 172 字符（含 1 个 `=`），浏览器实测 172 字符；
  // JSEncrypt 只给 171 字符。按标准 Base64 补齐到 4 的倍数，否则服务端
  // 解密失败（HAR 对照：差异 6）。
  let padded = encrypted;
  while (padded.length % 4 !== 0) padded += '=';
  return padded;
}

/**
 * 按 IAM index.js `namepass_post` 逻辑构造表单请求体：
 * 先对全表单做 URL 编码序列化，再把 URL 编码后的明文密码段替换为 RSA 密文。
 *
 * 密文编码按请求形态区分（HAR 对照：浏览器 XHR [12] 与表单 [13] 各有正确编码）：
 * - 表单导航形态（默认，encodePassword=true）：密文 percent-encode
 *   （Base64 的 + / = 必须编码，否则服务端把字面 + 解码为空格、密文被破坏）；
 * - 预认证 XHR 形态（encodePassword=false）：密文原文（浏览器 XHR 即如此）。
 *
 * 表单体不含 entityId：浏览器表单体与 Node 忠实探针均不含它，entityId 只在
 * POST URL 查询参数中（HAR 对照：已证伪/非差异）。
 */
export function buildAuthnEngineFormBody(
  fields: Record<string, string>,
  username: string,
  plainPassword: string,
  encryptedPassword: string,
  checkcode = '',
  options: { encodePassword?: boolean } = {},
): string {
  const params = new URLSearchParams();
  const orderedKeys = [
    'j_username',
    'j_password',
    'j_checkcode',
    'op',
    'spAuthChainCode',
    'authnLcKey',
    'authenTypes',
    'spAuthentication',
    'authMethodIDs',
  ];

  const assigned = new Set<string>();
  const mergedValues: Record<string, string> = {
    ...fields,
    j_username: username,
    j_password: plainPassword,
    j_checkcode: checkcode,
    op: fields.op || 'login',
    spAuthChainCode: fields.spAuthChainCode ?? '',
  };
  // entityId 不进表单体（只在 POST URL 查询参数中），与浏览器行为一致。
  delete mergedValues.entityId;

  for (const key of orderedKeys) {
    if (key in mergedValues) {
      params.set(key, mergedValues[key]);
      assigned.add(key);
    }
  }
  for (const [key, val] of Object.entries(mergedValues)) {
    if (!assigned.has(key)) {
      params.set(key, val);
    }
  }

  const serialized = params.toString();
  const encodedPwdPair = new URLSearchParams({ j_password: plainPassword }).toString();
  const pwdPairRegex = new RegExp(`(^|&)${escapeRegExp(encodedPwdPair)}(?=&|$)`);
  if (!pwdPairRegex.test(serialized)) {
    throw new Error('构造 AuthnEngine 登录表单请求体失败');
  }

  // 注意：RSA 密文是 Base64，几乎总含有 + / =。表单是
  // application/x-www-form-urlencoded，服务端会把字面 + 解码为空格，
  // 密文被破坏后 RSA 解密失败、登录被拒。浏览器提交表单时会自动
  // 把密文 percent-encode（+ -> %2B），所以表单形态必须同样编码；
  // 之前直接拼接原文是登录始终被拒的根因。
  // 但预认证 XHR 形态恰好相反：浏览器 XHR [12] 发的是原文密文
  // （172 字符，含字面 + / =），服务端按原文接收——两种形态各有其正确的编码。
  const passwordPair =
    options.encodePassword === false
      ? `j_password=${encryptedPassword}`
      : `j_password=${encodeURIComponent(encryptedPassword)}`;
  return serialized.replace(
    pwdPairRegex,
    (_match, prefix: string) => `${prefix}${passwordPair}`
  );
}

const AUTH_REJECTED_MESSAGE = '统一身份认证未通过，请检查账号密码后重试。';

/**
 * 去掉 URL 中可能附带的 `;http://allt.tongji.edu.cn` 等矩阵/后缀片段，避免 new URL() 抛错或误判。
 */
function stripUrlSemicolonSuffix(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  const semiIdx = trimmed.indexOf(';');
  return semiIdx >= 0 ? trimmed.slice(0, semiIdx) : trimmed;
}

/**
 * 根据 Web 端跟随重定向后的最终页面 URL 判定 AuthnEngine 认证结果。
 */
function classifyAuthnEngineFinalUrl(
  finalUrl: string
): { status: 'authenticated' } | { status: 'rejected'; message: string } | null {
  const cleaned = stripUrlSemicolonSuffix(finalUrl);
  if (!cleaned) return null;

  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;
    const lowerPath = pathname.toLowerCase();

    if (host === '1.tongji.edu.cn' || host === 'all.tongji.edu.cn') {
      return { status: 'authenticated' };
    }
    if (host === 'iam.tongji.edu.cn' && pathname.startsWith('/idp/profile/')) {
      return { status: 'authenticated' };
    }
    // 登录页 URL 优先于 loginSuccess 检查，避免登录页 query 中携带回调 loginSuccess 参数时误判
    if (lowerPath.includes('actionauthchain') || lowerPath.includes('authnengine')) {
      return { status: 'rejected', message: AUTH_REJECTED_MESSAGE };
    }
    if (lowerPath.includes('loginsuccess')) {
      return { status: 'authenticated' };
    }
    if (host === 'iam.tongji.edu.cn' || lowerPath.includes('error')) {
      return { status: 'rejected', message: AUTH_REJECTED_MESSAGE };
    }
    return null;
  } catch {
    // 相对路径或非完整 URL：剥离查询与锚点后按路径匹配
    const pathOnly = cleaned.split(/[?#]/)[0].toLowerCase();
    if (pathOnly.includes('actionauthchain') || pathOnly.includes('authnengine')) {
      return { status: 'rejected', message: AUTH_REJECTED_MESSAGE };
    }
    if (pathOnly.includes('loginsuccess') || pathOnly.startsWith('/idp/profile/')) {
      return { status: 'authenticated' };
    }
    if (pathOnly.includes('error') || pathOnly.startsWith('/idp/')) {
      return { status: 'rejected', message: AUTH_REJECTED_MESSAGE };
    }
    return null;
  }
}

/**
 * 判定 AuthnEngine POST 的整条 HTTP 响应。服务端对认证失败返回 3xx 重定向到错误页
 * （而非 JSON），此时直接判定为凭证未通过；若响应体已是 IAM 错误页
 * （含“无登录认证用户信息”），同样判定为凭证未通过，避免把空响应误报成其他错误。
 *
 * 注意：认证通过时服务端同样返回 3xx——跳向业务系统（1.tongji.edu.cn /
 * all.tongji.edu.cn 的单点登录入口），而不是 JSON。桌面浏览器实测：带正确
 * 凭证的 POST 返回跨域 302 到 1.tongji.edu.cn（opaque-redirect），即通过。
 * 所以 3xx 不能一律判失败，必须看 Location：跳向业务系统 = 通过，
 * 跳回 IAM / 无 Location = 未通过。
 * 另：一网通办（SYS20230075）走 OAuth2，认证通过后先跳回 IAM 的 OAuth2 授权码
 * SSO 端点（/idp/profile/OAUTH2/AuthorizationCode/SSO），由它发 code 再回业务系统；
 * 真机诊断证实 POST 成功时 Location 正是该端点，失败时不会走到 /idp/profile/，
 * 所以该路径前缀同样判为通过。
 *
 * Web 端 fetch 改为 redirect:'follow' 后，POST 会自动跟随 302 拿到最终页面（status 200），
 * 此时可通过传入 finalUrl（已由 HttpClient 还原为 Tongji 地址）按最终 URL 判定；
 * 若响应本身是 JSON 对象或 JSON 字符串（含 view 等字段），仍优先走原有的 JSON 判定路径。
 */
export function classifyAuthnEngineHttpResponse(
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
  finalUrl?: string
): AuthnEngineOutcome | { status: 'rejected'; message: string } {
  if (status >= 300 && status < 400) {
    const location =
      headers.location || headers.Location || headers.LOCATION || '';
    if (location) {
      try {
        const locUrl = new URL(stripUrlSemicolonSuffix(location));
        const locHost = locUrl.hostname.toLowerCase();
        if (locHost === '1.tongji.edu.cn' || locHost === 'all.tongji.edu.cn') {
          return { status: 'authenticated' };
        }
        // 一网通办（SYS20230075）走 OAuth2：认证通过后 AuthnEngine 不直接跳业务系统，
        // 而是跳回 IAM 的 OAuth2 授权码 SSO 端点（/idp/profile/OAUTH2/AuthorizationCode/SSO），
        // 由它发 code 再回业务系统。真机诊断证实：POST 成功时 Location 正是该端点，
        // 旧逻辑只认 1/all 域名会把它误判成“账密不对”。
        // 注意：该 Location 只能说明表单被接受、进入了 SSO 流程——上海直连实测证实，
        // 假凭证（完整会话）POST 后同样 302 到该端点，但 SSO 端点返回 200 IAM 错误页、
        // 不签发 code。真正的通过与否要看 SSO 跟随终点（isSsoAuthorizationComplete），
        // 由 submitAuthnEngineLogin 在跟随 SSO 端点后校验；此处不作最终判定。
        if (
          locHost === 'iam.tongji.edu.cn' &&
          locUrl.pathname.startsWith('/idp/profile/')
        ) {
          return { status: 'authenticated' };
        }
      } catch {
        // Location 不是合法绝对 URL（如相对路径）：仍在 IAM 内，判未通过
      }
    }
    return {
      status: 'rejected',
      message: AUTH_REJECTED_MESSAGE,
    };
  }
  if (typeof data === 'string' && data.includes('无登录认证用户信息')) {
    return {
      status: 'rejected',
      message: AUTH_REJECTED_MESSAGE,
    };
  }
  // Web 端跟随重定向后 finalUrl 落在 IAM OAuth2 SSO 端点（/idp/profile/）时，
  // 不能只看 URL 就判通过：假凭证时该端点返回 200 HTML 错误页
  // （<title>错误信息</title>），不看 body 会误判为通过，失败要到后面的
  // getSessionUser 403 才暴露。先看 body 是错误页就判未通过；
  // 不是错误页再按现有逻辑（finalUrl 判定）走。
  if (finalUrl && typeof data === 'string') {
    const lowerFinal = finalUrl.toLowerCase();
    if (lowerFinal.includes('/idp/profile/') && data.includes('错误信息')) {
      return {
        status: 'rejected',
        message: AUTH_REJECTED_MESSAGE,
      };
    }
  }
  // Web 端跟随重定向后 finalUrl 落在 1 系统 loginIn 回调且最终页是 JSON 错误
  // （如 code 校验失败返回的 404 {"status":404,...}）：认证并未成功，
  // 不能按 finalUrl 的 1.tongji.edu.cn 主机名判通过。注意排除 loginSuccess
  // 的 /404 500 JSON——那是认证已成功、只是落地页加载失败，应继续判通过。
  if (finalUrl && data && typeof data === 'object' && !Array.isArray(data)) {
    const lowerFinal = finalUrl.toLowerCase();
    const errStatus = (data as Record<string, unknown>).status;
    if (
      typeof errStatus === 'number' &&
      errStatus >= 400 &&
      lowerFinal.includes('loginin') &&
      !lowerFinal.includes('loginsuccess')
    ) {
      return {
        status: 'rejected',
        message: AUTH_REJECTED_MESSAGE,
      };
    }
  }
  // Web 端跟随重定向后，最终页可能是 JSON 错误页（如 loginSuccess 落到 /404 的
  // 500 JSON {"status":500,"path":"/auth-protocol-core/404"}）。此时若最终 URL 已不
  // 在 AuthnEngine/ActionAuthChain，说明发生了重定向，应先按最终 URL 判定——否则
  // 下面的 JSON 判定会因缺少 LoginHandler 字段抛“未预期的认证状态”，根本走不到
  // finalUrl。若最终 URL 仍是 AuthnEngine 本身（未重定向、直接返回 JSON），保持
  // JSON 优先，这样 MFA/验证码（JSON 里带 view 字段）不受影响。
  if (finalUrl) {
    const lowerFinal = finalUrl.toLowerCase();
    if (!lowerFinal.includes('authnengine') && !lowerFinal.includes('actionauthchain')) {
      const redirectedOutcome = classifyAuthnEngineFinalUrl(finalUrl);
      if (redirectedOutcome) {
        return redirectedOutcome;
      }
    }
  }
  // JSON 响应优先按原有结构判定（即使传入了包含 AuthnEngine 的 finalUrl）
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return classifyAuthnEngineResponse(data);
  }
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return classifyAuthnEngineResponse(parsed);
        }
      } catch {
        // 非合法 JSON 对象，继续尝试按最终 URL 判定
      }
    }
  }
  if (finalUrl) {
    const finalUrlOutcome = classifyAuthnEngineFinalUrl(finalUrl);
    if (finalUrlOutcome) {
      return finalUrlOutcome;
    }
  }
  return classifyAuthnEngineResponse(data);
}

/**
 * 判定 OAuth2 SSO 端点（/idp/profile/OAUTH2/AuthorizationCode/SSO）跟随是否真正完成了授权。
 *
 * AuthnEngine POST 返回 302 到该端点只说明表单被接受、交给了 SSO 流程，不等于认证成功：
 * 假凭证时 SSO 端点返回 200 IAM 错误页（<title>错误信息</title>），不签发 code、
 * 也不跳回业务系统，跟随终点仍停在 IAM 域内。真凭证时 SSO 端点签发 code 并跳回
 * 业务系统（loginSuccess），跟随终点落在 all/1.tongji.edu.cn。
 * 所以终点仍在 IAM 域内（或 URL 非法）= 授权未完成；终点在业务系统 = 授权完成。
 * 注意：业务系统落地页本身加载失败（如 loginSuccess 的 /404 500 JSON）是另一回事，
 * 不应按此判定为认证失败——code 已签发、会话已建立。
 */
export function isSsoAuthorizationComplete(finalUrl: string): boolean {
  try {
    const host = new URL(finalUrl).hostname.toLowerCase();
    return host !== 'iam.tongji.edu.cn';
  } catch {
    return false;
  }
}

/**
 * 解析 `displayVerificationCode.do` 的响应。服务端返回裸 JSON 布尔值：
 * false=无需验证码，true=需要验证码。非布尔/未知响应按“需要验证码”处理
 *（fail-closed：避免在实际需要验证码时白白提交一次凭证）。
 */
export function isCaptchaRequiredByDisplayVerificationCode(data: unknown): boolean {
  if (data === false || data === 'false') return false;
  if (data === true || data === 'true') return true;
  return true;
}

/**
 * 从 loginIn 落到的 ssologin URL 解析 SSO token 三参数（uid、token、ts）。
 * 三者齐全才返回对象，否则返回 null（调用方不应继续换 sessionid）。
 */
export function parseSsoTokenFromUrl(
  url: string,
): { uid: string; token: string; ts: string } | null {
  try {
    const u = new URL(url);
    const uid = u.searchParams.get('uid') ?? '';
    const token = u.searchParams.get('token') ?? '';
    const ts = u.searchParams.get('ts') ?? '';
    if (!uid || !token || !ts) return null;
    return { uid, token, ts };
  } catch {
    return null;
  }
}

/**
 * 解析 `POST /api/sessionservice/session/login`（token 换 sessionid）的响应。
 * 服务端返回 {code:200, data:{sessionid, uid, aesKey, aesIv, ...}}，兼容 data 为 null 或
 * 字段直接挂在顶层的情况。code 非 200 或无 sessionid 时只返回已解析的部分字段，
 * 调用方以 sessionId 有无判定换取是否成功。
 */
export function classifySessionLoginResponse(data: unknown): {
  code?: number;
  sessionId?: string;
  uid?: string;
  aesKey?: string;
  aesIv?: string;
} {
  if (!data || typeof data !== 'object') return {};
  const root = data as Record<string, unknown>;
  const inner =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const out: { code?: number; sessionId?: string; uid?: string; aesKey?: string; aesIv?: string } =
    {};
  if (typeof root.code === 'number') {
    out.code = root.code;
  } else if (typeof root.code === 'string' && /^\d+$/.test(root.code.trim())) {
    out.code = Number(root.code.trim());
  }
  const sid = inner.sessionid ?? inner.sessionId;
  if (typeof sid === 'string' && sid.length > 0) out.sessionId = sid;
  if (inner.uid !== undefined && inner.uid !== null && String(inner.uid).length > 0) {
    out.uid = String(inner.uid);
  }
  if (typeof inner.aesKey === 'string' && inner.aesKey.length > 0) out.aesKey = inner.aesKey;
  if (typeof inner.aesIv === 'string' && inner.aesIv.length > 0) out.aesIv = inner.aesIv;
  return out;
}

/**
 * 判定预认证 XHR（POST /idp/authcenter/ActionAuthChain）的响应。
 *
 * 浏览器登录的第一步：XHR 校验凭证、建立服务端认证会话，响应 200 JSON，
 * 键 `loginFailed`。loginFailed 为真 = 凭证被拒（浏览器式拒绝点）；
 * 为假 = 校验通过、会话已建立，页面 JS 随后提交 AuthnEngine 表单。
 * 注意：服务端对 loginFailed 的类型不一致——成功时为布尔值 false
 * （`{"loginFailed":false}`，23 字节），失败时为字符串 "true"
 * （附 `authnErrorTip`，如“图形验证码错误，请重新输入”）。两种都要认。
 * 响应不是 JSON 或缺 loginFailed 键时抛错，由调用方按失败处理。
 */
export function classifyPreAuthXhrResponse(data: unknown): {
  loginFailed: boolean;
  errorTip?: string;
} {
  let obj: Record<string, unknown> | null = null;
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) {
      throw new Error('预认证 XHR 返回了空响应');
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      throw new Error('预认证 XHR 响应不是有效的 JSON');
    }
  } else if (data && typeof data === 'object' && !Array.isArray(data)) {
    obj = data as Record<string, unknown>;
  }
  if (!obj || !('loginFailed' in obj)) {
    throw new Error('预认证 XHR 响应缺少 loginFailed 字段');
  }
  const raw = obj.loginFailed;
  const loginFailed = raw === true || raw === 'true';
  const errorTip =
    typeof obj.authnErrorTip === 'string' && obj.authnErrorTip.trim()
      ? obj.authnErrorTip.trim()
      : undefined;
  return errorTip ? { loginFailed, errorTip } : { loginFailed };
}

/**
 * 解析并判定 AuthnEngine 返回的 JSON 结果
 */
export function classifyAuthnEngineResponse(data: unknown): AuthnEngineOutcome {
  let obj: Record<string, unknown> | null = null;

  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) {
      throw new Error('AuthnEngine 返回了空响应');
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      throw new Error('AuthnEngine 响应不是有效的 JSON');
    }
  } else if (data && typeof data === 'object' && !Array.isArray(data)) {
    obj = data as Record<string, unknown>;
  }

  if (!obj) {
    throw new Error('AuthnEngine 响应结构无效');
  }

  if ('LoginHandlerAUTHENTICATIONERRORTIPKEY' in obj && obj.LoginHandlerAUTHENTICATIONERRORTIPKEY) {
    const serverInfo =
      typeof obj.LoginHandlerAUTHENTICATIONINFOKEY === 'string' &&
      obj.LoginHandlerAUTHENTICATIONINFOKEY.trim()
        ? obj.LoginHandlerAUTHENTICATIONINFOKEY.trim()
        : String(obj.LoginHandlerAUTHENTICATIONERRORTIPKEY);

    if (serverInfo.includes('验证码')) {
      return { status: 'needs_captcha', message: serverInfo };
    }
    throw new Error(serverInfo);
  }

  const view = obj.view;
  if (view === 'none') {
    return { status: 'authenticated' };
  }

  if (view !== undefined && view !== null && String(view).trim() !== '') {
    return {
      status: 'needs_mfa',
      view: String(view),
      message: '需要二次认证或安全验证，请在页面中手动完成登录',
    };
  }

  throw new Error('AuthnEngine 返回了未预期的认证状态');
}

/**
 * 判断响应是否仍处于 IAM/CAS 登录页、重定向或会话失效状态
 */
export function isIamOrCasLoginResponse(
  url: string,
  status: number,
  headers: Record<string, string>,
  body: unknown
): boolean {
  const location = headers.location || '';
  if (status >= 300 && status < 400 && location) {
    const lowerLoc = location.toLowerCase();
    if (
      lowerLoc.includes('iam.tongji.edu.cn') ||
      lowerLoc.includes('ids.tongji.edu.cn') ||
      lowerLoc.includes('/idp/') ||
      lowerLoc.includes('/nidp/') ||
      lowerLoc.includes('/ssologin') ||
      lowerLoc.includes('login')
    ) {
      return true;
    }
  }

  if (status === 401 || status === 403) {
    return true;
  }

  const lowerUrl = (url || '').toLowerCase();
  if (
    lowerUrl.includes('iam.tongji.edu.cn') ||
    lowerUrl.includes('ids.tongji.edu.cn') ||
    lowerUrl.includes('/idp/authcenter/')
  ) {
    return true;
  }

  if (typeof body === 'string') {
    const lowerBody = body.toLowerCase();
    if (
      body.includes('authen1Form') ||
      body.includes('无登录认证用户信息') ||
      body.includes('统一身份认证') ||
      lowerBody.includes('iam.tongji.edu.cn/idp/') ||
      lowerBody.includes('/nidp/app/login')
    ) {
      return true;
    }
    if (
      lowerBody.includes('sessionid is not exist') ||
      lowerBody.includes('session expired') ||
      body.includes('会话过期') ||
      body.includes('登录已过期')
    ) {
      return true;
    }
  } else if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const msg = String(record.message ?? record.msg ?? '');
    const lowerMsg = msg.toLowerCase();
    if (
      lowerMsg.includes('sessionid is not exist') ||
      lowerMsg.includes('session expired') ||
      lowerMsg.includes('unauthorized') ||
      msg.includes('未登录') ||
      msg.includes('会话过期') ||
      msg.includes('登录已过期')
    ) {
      return true;
    }
  }

  return false;
}

export type SessionUserCheckResult =
  | { outcome: 'valid'; sessionId: string }
  | { outcome: 'invalid'; reason: string }
  | { outcome: 'unknown'; reason: string };

/**
 * 判定 getSessionUser 的响应：只有真正返回 sessionid 才算 1 系统会话有效（B 块）。
 *
 * 工作台是 Vue SPA 壳，未登录也返回 200，所以 GET 工作台无法识别失效；
 * getSessionUser 是真正需要认证的接口，1 系统会话失效时返回 401 或不返回 sessionid。
 * 无法证明失效的情况（非 401 的 HTTP 异常）返回 unknown——调用方按网络问题处理，
 * 不清空、不重登，避免把服务端抖动误判为会话失效。
 */
export function classifySessionUserResponse(
  status: number,
  data: unknown,
  headers: Record<string, string> = {}
): SessionUserCheckResult {
  if (status === 401 || status === 403) {
    return {
      outcome: 'invalid',
      reason: `1 系统会话已失效（getSessionUser 返回 HTTP ${status}）`,
    };
  }
  if (status >= 300 && status < 400) {
    const location = headers.location || headers.Location || '';
    const lowerLoc = location.toLowerCase();
    if (
      lowerLoc.includes('iam.tongji.edu.cn') ||
      lowerLoc.includes('ids.tongji.edu.cn') ||
      lowerLoc.includes('/idp/')
    ) {
      return {
        outcome: 'invalid',
        reason: '1 系统会话已失效（getSessionUser 跳回统一身份认证登录页）',
      };
    }
    return {
      outcome: 'unknown',
      reason: `会话校验接口异常（HTTP ${status}），未判定为失效`,
    };
  }
  if (status !== 200) {
    return {
      outcome: 'unknown',
      reason: `会话校验接口异常（HTTP ${status}），未判定为失效`,
    };
  }

  let obj: Record<string, unknown> | null = null;
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        obj = null;
      }
    }
  } else if (data && typeof data === 'object' && !Array.isArray(data)) {
    obj = data as Record<string, unknown>;
  }
  const payload =
    obj && obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : obj;
  const sessionId = payload ? (payload.sessionid ?? payload.sessionId) : undefined;
  if (typeof sessionId === 'string' && sessionId.trim()) {
    return { outcome: 'valid', sessionId: sessionId.trim() };
  }
  return {
    outcome: 'invalid',
    reason: 'getSessionUser 未返回 sessionid（1 系统会话未建立或已失效）',
  };
}

function extractAutoSubmitSamlForm(
  html: string,
  currentUrl: string
): { method: 'GET' | 'POST'; actionUrl: string; body: string } | null {
  if (!html || typeof html !== 'string' || html.includes('authen1Form')) {
    return null;
  }

  const formMatch = html.match(/<form\b([^>]*)>([\s\S]*?)<\/form>/i);
  if (!formMatch) return null;

  const formAttrs = parseTagAttributes(formMatch[1]);
  const formInner = formMatch[2];
  const inputTags = formInner.match(/<input\b[^>]*>/gi) || [];
  const params = new URLSearchParams();
  let hasSsoToken = false;

  for (const tag of inputTags) {
    const attrs = parseTagAttributes(tag);
    if (!attrs.name) continue;
    params.set(attrs.name, attrs.value ?? '');
    if (/^(SAMLResponse|SAMLRequest|RelayState|ticket)$/i.test(attrs.name)) {
      hasSsoToken = true;
    }
  }

  const hasAutoSubmitHint =
    hasSsoToken ||
    /\.submit\s*\(/i.test(html) ||
    /onload\s*=/i.test(html);

  if (!hasAutoSubmitHint || !formAttrs.action) {
    return null;
  }

  let resolvedAction: string;
  try {
    resolvedAction = new URL(formAttrs.action, currentUrl).toString();
  } catch {
    return null;
  }

  if (!isKnownCampusDomain(resolvedAction)) {
    return null;
  }

  const method = (formAttrs.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  return {
    method,
    actionUrl: resolvedAction,
    body: params.toString(),
  };
}

function extractMetaRefreshUrl(html: string, currentUrl: string): string | null {
  if (!html || typeof html !== 'string') return null;
  const match = html.match(
    /<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*content\s*=\s*(?:"([^"]*)"|'([^']*)')/i
  );
  const content = match?.[1] ?? match?.[2];
  if (!content) return null;
  const urlMatch = content.match(/url\s*=\s*['"]?([^'";\s]+)/i);
  if (!urlMatch?.[1]) return null;
  try {
    const resolved = new URL(decodeHtmlEntities(urlMatch[1]), currentUrl).toString();
    return isKnownCampusDomain(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

interface ManualNavStepResult {
  url: string;
  status: number;
  headers: Record<string, string>;
  data: unknown;
}

/**
 * 同济大学统一身份认证（IAM / CAS）程序化后台登录服务
 * 严格使用 HttpClient（原生 CapacitorHttp）复现浏览器登录表单提交流程，
 * 绝不嵌入浏览器/WebView 登录，绝不接入开放平台接口。
 */
export class CasLoginService {
  private static inFlightEnsurePromise: Promise<CasLoginResult> | null = null;
  /** 正在进行的 login() 调用：并发重入时直接复用，不再开第二次登录。
   * 否则第二次登录开头的 clearDomainsAndNativeCookies 会清掉第一次刚建好的
   * 1 系统会话（JSESSIONID），且第二次的 SSO 步未必能再拿到它，导致同步 401。 */
  private static inFlightLoginPromise: Promise<CasLoginResult> | null = null;

  /**
   * 原生端兜底：CapacitorHttp 未必在响应头里暴露 Set-Cookie，
   * 此时从原生 Cookie 容器回捕当前 URL 的 Cookie 并入 jar。
   * 失败时静默忽略（响应头路径仍是主渠道）；Web 端不执行。
   * 注意：Capacitor 的 getCookies 永远不返回 HttpOnly Cookie（getCookiesAsMap 会过滤掉），
   * 而 IAM 的 SESSION / _idp_authn_lc_key 恰好都是 HttpOnly，因此这里只能补非 HttpOnly 的缺口，
   * IAM 会话必须靠响应头 Set-Cookie 进入 jar；回捕以 path='/' 写入，jar 按路径长度优先取 Cookie，
   * 响应头给出的 /idp 新鲜会话不会被回捕的旧值覆盖。
   */
  private static async syncNativeCookiesIntoJar(jar: SessionCookieJar, url: string): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const cookieMap = await CapacitorCookies.getCookies({ url });
      if (!cookieMap || typeof cookieMap !== 'object') return;
      const hostname = new URL(url).hostname.toLowerCase();
      for (const [name, val] of Object.entries(cookieMap)) {
        if (!name || typeof val !== 'string' || val === '') continue;
        jar.put({
          name,
          value: val,
          domain: hostname,
          hostOnly: true,
          path: '/',
          httpOnly: false,
          secure: url.startsWith('https://'),
          isExpired: false,
        });
      }
    } catch {
      // 原生容器不可用时忽略，响应头路径仍是主渠道
    }
  }

  private static async followRedirectsManually(
    startUrl: string,
    jar: SessionCookieJar,
    options: { stopAtUrlSubstring?: string; followHtmlAutoForms?: boolean } = {}
  ): Promise<ManualNavStepResult> {
    let nextRequest: { url: string; method: 'GET' | 'POST'; body?: string } = {
      url: startUrl,
      method: 'GET',
    };

    for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
      // 1 系统 loginIn 会 302 到明文 http://1.tongji.edu.cn/ssologin（服务端行为）；
      // iOS ATS 拒绝明文 http，Node 则放行。信任域内的 http 目标（初始 URL、重定向、
      // SAML 自动表单、meta refresh 全经 nextRequest 流转）一律先升级为 https 再请求。
      nextRequest.url = upgradeHttpToHttpsForCampus(nextRequest.url);
      if (!isKnownCampusDomain(nextRequest.url)) {
        throw new Error(`重定向目标不在 *.tongji.edu.cn 信任域内: ${nextRequest.url}`);
      }

      const cookieHeader = jar.getCookieHeaderForUrl(nextRequest.url);
      const headers: Record<string, string> = {};
      if (cookieHeader) {
        headers.Cookie = cookieHeader;
      }
      if (nextRequest.method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }

      const res = await HttpClient.request<unknown>(nextRequest.url, {
        method: nextRequest.method,
        headers,
        body: nextRequest.body,
        disableRedirects: true,
        skipStoredCookies: true,
        timeout: LOGIN_TIMEOUT_MS,
      });

      // Web 端 HttpClient 会自动跟随重定向，res.url 为还原后的最终 Tongji 地址；原生端与 nextRequest.url 一致
      const effectiveUrl = res.url || nextRequest.url;

      jar.ingestHeaders(res.headers, res.rawHeaders, effectiveUrl);
      await this.syncNativeCookiesIntoJar(jar, effectiveUrl);
      recordLoginDiag(
        'hop',
        `${nextRequest.method} ${nextRequest.url} -> ${res.status}` +
          (effectiveUrl !== nextRequest.url ? ` finalUrl=${effectiveUrl.slice(0, 80)}` : '') +
          ` ${headerSetCookieSummary(res.headers)}` +
          ` location=${res.headers.location ? String(res.headers.location).slice(0, 80) : '(无)'}` +
          ` jar=[${jarSummary(jar)}]`
      );

      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        // 重定向目标先升级再用：stopAtUrlSubstring 提前返回时调用方拿到的也是 https。
        const redirectTarget = upgradeHttpToHttpsForCampus(
          new URL(res.headers.location, nextRequest.url).toString()
        );
        if (!isKnownCampusDomain(redirectTarget)) {
          throw new Error(`重定向地址不在 *.tongji.edu.cn 信任域内: ${redirectTarget}`);
        }
        if (
          options.stopAtUrlSubstring &&
          redirectTarget.includes(options.stopAtUrlSubstring)
        ) {
          return {
            url: redirectTarget,
            status: res.status,
            headers: res.headers,
            data: res.data,
          };
        }
        nextRequest = { url: redirectTarget, method: 'GET' };
        continue;
      }

      // Web 端自动跟随到最终页（如 status 200 的 ActionAuthChain）时同样响应 stopAtUrlSubstring
      if (
        options.stopAtUrlSubstring &&
        effectiveUrl.includes(options.stopAtUrlSubstring)
      ) {
        return {
          url: upgradeHttpToHttpsForCampus(effectiveUrl),
          status: res.status,
          headers: res.headers,
          data: res.data,
        };
      }

      if (options.followHtmlAutoForms && typeof res.data === 'string') {
        const samlForm = extractAutoSubmitSamlForm(res.data, effectiveUrl);
        if (samlForm) {
          if (samlForm.method === 'GET') {
            const targetUrl = new URL(samlForm.actionUrl);
            if (samlForm.body) {
              const extraParams = new URLSearchParams(samlForm.body);
              extraParams.forEach((v, k) => targetUrl.searchParams.set(k, v));
            }
            nextRequest = { url: targetUrl.toString(), method: 'GET' };
          } else {
            nextRequest = {
              url: samlForm.actionUrl,
              method: 'POST',
              body: samlForm.body,
            };
          }
          continue;
        }

        const metaRefreshUrl = extractMetaRefreshUrl(res.data, effectiveUrl);
        if (metaRefreshUrl && metaRefreshUrl !== effectiveUrl) {
          nextRequest = { url: metaRefreshUrl, method: 'GET' };
          continue;
        }
      }

      return {
        url: effectiveUrl,
        status: res.status,
        headers: res.headers,
        data: res.data,
      };
    }

    throw new Error('单点登录重定向次数过多');
  }

  /**
   * 向 IAM AuthnEngine 提交账号密码完成一次认证（登录流程的 c–f 步，可复用于多个入口）。
   *
   * 流程：GET crypt.js 取 RSA 公钥 → JSEncrypt 加密密码 → 构造表单 → 发 POST 前把 jar 里
   * 的 IAM 会话写回原生容器 → POST → 按响应分类（通过/拒绝/验证码/二次认证）→ 通过且跳向
   * IAM OAuth2 SSO 端点时先跟随它完成授权码流程。成功返回 postLocation（POST 的跳转目标，
   * 调用方据此继续跟随到业务系统）；失败返回原因。jar 会被更新（POST 响应与跟随的 Set-Cookie）。
   */
  private static async submitAuthnEngineLogin(
    parsedPage: ParsedIamLoginPage,
    loginPageUrl: string,
    jar: SessionCookieJar,
    credentials: { username: string; password: string }
  ): Promise<
    | { status: 'authenticated'; postLocation: string }
    | { status: 'failed'; message: string }
    | { status: 'needs_captcha'; message: string }
    | { status: 'needs_mfa'; message: string; view: string }
  > {
    // c. GET crypt.js 提取未注释掉的 RSA 公钥
    const cryptRes = await HttpClient.request<string>(parsedPage.cryptJsUrl, {
      method: 'GET',
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    const publicKey = extractRsaPublicKeyFromCryptJs(
      typeof cryptRes.data === 'string' ? cryptRes.data : String(cryptRes.data ?? '')
    );

    // d. 使用 JSEncrypt（PKCS#1 v1.5）加密密码
    const encryptedPassword = encryptPasswordWithRsa(credentials.password, publicKey);
    // spAuthChainCode 必须为页面 JS 填入的 32 字符常量（parseIamLoginPage 已从内联脚本提取）；
    // 空值提交会被服务端拒绝，在预认证前 fail-fast，不要浪费一次凭证提交。
    const chainCode = parsedPage.fields.spAuthChainCode ?? '';
    if (!/^[0-9a-f]{32}$/i.test(chainCode)) {
      recordLoginDiag('pre-auth', '拦截：spAuthChainCode 未提取到 32 字符常量，未发 POST');
      return {
        status: 'failed',
        message: '未能从登录页提取认证链码（spAuthChainCode），请检查网络后重试。',
      };
    }
    // j_checkcode：HTML 原值 6 字符占位（如“请输入验证码”）；浏览器提交前不替换它，
    // 只是 URL 编码后发出去（编码后 54 字符）。buildAuthnEngineFormBody 内部编码。
    const checkcode = parsedPage.fields.j_checkcode ?? '';
    const loginOrigin = new URL(parsedPage.actionUrl).origin;

    // iOS 上 URLSession 会用共享 Cookie 容器里的 Cookie 覆盖手动设置的 Cookie 请求头；
    // 而 Capacitor 自身按 "," 切分 Set-Cookie 会把带 Expires 的 _idp_authn_lc_key 存错域
    // （见 Capacitor issue #6280 同类问题），导致共享容器里只有 SESSION、缺 _idp_authn_lc_key。
    // 每次发 POST 之前先把 jar 里已正确解析的 IAM 会话写回原生容器（保留 /idp 路径），
    // 再发请求；手动 Cookie 头同时保留，两种路径各取其一都能带上完整会话。
    const syncIamCookiesToNativeStore = async (url: string): Promise<void> => {
      if (!Capacitor.isNativePlatform()) return;
      const hostname = new URL(url).hostname.toLowerCase();
      const iamEntries = jar.getDomainCookieEntries(hostname);
      if (iamEntries.length === 0) return;
      await CookieStorageService.syncCookieEntriesToNativeStore(
        url,
        iamEntries.map((c) => ({
          name: c.name,
          value: c.value,
          path: c.path || '/',
          // 把原始 expires 带过去（_idp_authn_lc_key 有，SESSION 没有则由
          // 同步函数补远期日期，避免 iOS 空 expires= 丢 Cookie）
          expires: c.expires,
        }))
      );
    };

    // d0. 验证码检查：displayVerificationCode.do。返回 true=需要验证码——
    // 此时不提交凭证，直接返回 needs_captcha（浏览器同样会先显示验证码）。
    // 返回 false 或调用失败/响应不明确时继续：预认证 XHR 会给出最终判定
    // （若确实需要验证码，XHR 返回 loginFailed + 图形验证码错误）。
    try {
      const vcCookie = jar.getCookieHeaderForUrl(DISPLAY_VERIFICATION_CODE_URL);
      const vcHeaders: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01',
        Origin: loginOrigin,
        Referer: loginPageUrl,
      };
      if (vcCookie) vcHeaders.Cookie = vcCookie;
      const vcRes = await HttpClient.request<unknown>(DISPLAY_VERIFICATION_CODE_URL, {
        method: 'POST',
        headers: vcHeaders,
        body:
          `j_username=${encodeURIComponent(credentials.username)}` +
          `&j_authMethodID=1&spAuthChainCode=${encodeURIComponent(chainCode)}`,
        disableRedirects: true,
        skipStoredCookies: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      if (isCaptchaRequiredByDisplayVerificationCode(vcRes.data)) {
        recordLoginDiag('pre-auth', 'displayVerificationCode 返回 true：需要验证码，不提交凭证');
        return {
          status: 'needs_captcha',
          message: '当前需要输入图形验证码，请在统一身份认证页面中手动完成登录。',
        };
      }
      recordLoginDiag('pre-auth', 'displayVerificationCode 返回 false：无需验证码，继续');
    } catch (e) {
      recordLoginDiag(
        'pre-auth',
        `displayVerificationCode 调用失败，继续预认证：${e instanceof Error ? e.message : String(e)}`
      );
    }

    // d1. 预认证 XHR：POST ActionAuthChain（原文密文，XHR 头）。
    // 浏览器登录的第一步：校验凭证、建立服务端认证会话；响应 loginFailed=false
    // 才继续提交表单。跳过这一步直接 POST AuthnEngine，服务端查不到已认证会话，
    // SSO 端点返回「无登录认证用户信息」——这正是此前真假凭证症状相同的根因。
    const xhrUrl = `${ACTION_AUTH_CHAIN_XHR_BASE_URL}?authnLcKey=${encodeURIComponent(parsedPage.fields.authnLcKey)}`;
    const xhrBody = buildAuthnEngineFormBody(
      parsedPage.fields,
      credentials.username,
      credentials.password,
      encryptedPassword,
      checkcode,
      { encodePassword: false }
    );
    const xhrCookie = jar.getCookieHeaderForUrl(xhrUrl);
    await syncIamCookiesToNativeStore(xhrUrl);
    const xhrHeaders: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: '*/*',
      Origin: loginOrigin,
      Referer: loginPageUrl,
    };
    if (xhrCookie) xhrHeaders.Cookie = xhrCookie;
    const xhrRes = await HttpClient.request<unknown>(xhrUrl, {
      method: 'POST',
      headers: xhrHeaders,
      body: xhrBody,
      disableRedirects: true,
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    jar.ingestHeaders(xhrRes.headers, xhrRes.rawHeaders, xhrUrl);
    let preAuth: { loginFailed: boolean; errorTip?: string };
    try {
      preAuth = classifyPreAuthXhrResponse(xhrRes.data);
    } catch (e) {
      recordLoginDiag(
        'pre-auth-xhr',
        `预认证响应无法解析（status=${xhrRes.status}）：${e instanceof Error ? e.message : String(e)}`
      );
      return { status: 'failed', message: '预认证响应异常，请检查网络后重试。' };
    }
    recordLoginDiag(
      'pre-auth-xhr',
      `status=${xhrRes.status} loginFailed=${String(preAuth.loginFailed)} errorTip=${preAuth.errorTip ? '有' : '无'} jar=[${jarSummary(jar)}]`
    );
    if (preAuth.loginFailed) {
      if (preAuth.errorTip && preAuth.errorTip.includes('验证码')) {
        return {
          status: 'needs_captcha',
          message: '当前需要输入图形验证码，请在统一身份认证页面中手动完成登录。',
        };
      }
      return { status: 'failed', message: AUTH_REJECTED_MESSAGE };
    }
    recordLoginDiag('pre-auth-xhr', 'loginFailed=false：服务端认证会话已建立，继续表单 POST');

    // d2. 表单形态 POST AuthnEngine（编码后密文，导航头，无 X-Requested-With，
    // Content-Type 无 charset，Accept 为导航形态）。
    const formBody = buildAuthnEngineFormBody(
      parsedPage.fields,
      credentials.username,
      credentials.password,
      encryptedPassword,
      checkcode
    );

    const postCookie = jar.getCookieHeaderForUrl(parsedPage.actionUrl);
    recordLoginDiag(
      'pre-post',
      `postCookie=${postCookie ? `有(${postCookie.split(';').length}条)` : '无'} jar=[${jarSummary(jar)}]`
    );
    // 未拿到登录会话就不要发登录请求：没有 SESSION Cookie 时服务端无法关联
    // 本次认证，必然返回失败，还会被误报成“账号密码错误”。
    // 注意：该校验只在原生端生效。Web 端浏览器自己管 Cookie，fetch
    // 不向 JS 暴露 Set-Cookie（forbidden header），jar 永远是空的；
    // 但浏览器会凭 credentials:'include' 自动带上本站域下的会话 Cookie，
    // 所以 Web 端不能用 jar 是否为空来判断有没有会话。
    if (!postCookie && Capacitor.isNativePlatform()) {
      recordLoginDiag('pre-post', '拦截：jar 为空，未发 POST');
      return {
        status: 'failed',
        message: '未能获取统一身份认证的登录会话（登录页未返回会话 Cookie），请检查网络后重试。',
      };
    }
    await syncIamCookiesToNativeStore(parsedPage.actionUrl);
    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      Origin: loginOrigin,
      Referer: loginPageUrl,
    };
    if (postCookie) {
      authHeaders.Cookie = postCookie;
    }

    const authRes = await HttpClient.request<unknown>(parsedPage.actionUrl, {
      method: 'POST',
      headers: authHeaders,
      body: formBody,
      disableRedirects: true,
      skipStoredCookies: true,
      timeout: LOGIN_TIMEOUT_MS,
    });
    jar.ingestHeaders(authRes.headers, authRes.rawHeaders, parsedPage.actionUrl);

    // e. 解析整条 HTTP 响应：原生端按 3xx Location 判定，Web 端跟随重定向后按 authRes.url 判定；
    //    IAM 错误页同样判未通过；JSON 响应仍按 view 判定
    const outcome = classifyAuthnEngineHttpResponse(
      authRes.status,
      authRes.data,
      authRes.headers,
      authRes.url
    );
    // 诊断：最终响应的 content-type 与 body 摘要。真账号 1 系统回调失败时，
    // 仅凭 status/finalUrl 无法定性服务端到底返回了什么（debug 构建可见）。
    // 先脱敏再截取：响应体可能含会话数据，摘要只记脱敏后的前 500 字符。
    const respContentType =
      (authRes.headers as Record<string, string | undefined>)['content-type'] ||
      (authRes.headers as Record<string, string | undefined>)['Content-Type'] ||
      '(无)';
    const respBodySummary = ((): string => {
      const d: unknown = authRes.data;
      if (d == null) return '(无)';
      const text = typeof d === 'string' ? d : JSON.stringify(d);
      const compact = redactLogMessage(text.replace(/\s+/g, ' ').trim());
      return compact ? compact.slice(0, 500) : '(空)';
    })();
    recordLoginDiag(
      'post-authn',
      `status=${authRes.status} location=${authRes.headers.location ? String(authRes.headers.location).slice(0, 100) : '(无)'}` +
        ` finalUrl=${authRes.url ? String(authRes.url).slice(0, 100) : '(无)'}` +
        ` ${headerSetCookieSummary(authRes.headers)} outcome=${outcome.status} jar=[${jarSummary(jar)}]` +
        ` contentType=${respContentType} body=${respBodySummary}`
    );
    if (outcome.status === 'rejected') {
      return {
        status: 'failed',
        message: outcome.message,
      };
    }
    if (outcome.status === 'needs_captcha' || outcome.status === 'needs_mfa') {
      return outcome as
        | { status: 'needs_captcha'; message: string }
        | { status: 'needs_mfa'; message: string; view: string };
    }

    // f. 认证通过后：若 POST 跳向 IAM 的 OAuth2 SSO 端点（/idp/profile/OAUTH2/...），
    // 先跟随它完成 OAuth2 授权码流程（发 code 回业务系统、定型会话），再去业务系统；
    // 直接跳业务系统的 3xx 则无需这一步。
    // 注意：POST 的 302 只说明表单被接受，不等于认证成功——假凭证时 SSO 端点返回
    // 200 IAM 错误页，不签发 code，跟随终点仍停在 IAM 域内。必须校验跟随终点，
    // 否则假凭证会被误报成已认证（此前要到 getSessionUser 401 才暴露）。
    const postLocation = authRes.headers.location || authRes.headers.Location || '';
    if (postLocation) {
      try {
        const postLocUrl = new URL(postLocation);
        if (
          postLocUrl.hostname.toLowerCase() === 'iam.tongji.edu.cn' &&
          postLocUrl.pathname.startsWith('/idp/profile/')
        ) {
          recordLoginDiag('post-authn', `跟随 OAuth2 SSO 端点完成授权码流程: ${postLocation.slice(0, 100)}`);
          const ssoStep = await this.followRedirectsManually(postLocUrl.toString(), jar, {
            followHtmlAutoForms: true,
          });
          if (!isSsoAuthorizationComplete(ssoStep.url)) {
            recordLoginDiag(
              'post-authn',
              `SSO 端点未签发授权码（终点=${ssoStep.url.slice(0, 100)} status=${ssoStep.status}）: 凭证未通过`,
            );
            return { status: 'failed', message: AUTH_REJECTED_MESSAGE };
          }
        }
      } catch {
        // Location 不合法时跳过，由调用方继续处理
      }
    }

    return { status: 'authenticated', postLocation };
  }

  /**
   * 1 系统 SSO token 换 API 会话（sessionid）。
   *
   * loginIn 302 回跳落到 /ssologin?token=...&uid=...&ts=... 后，SPA 的 ssologin
   * 组件会拿这三个参数 POST /api/sessionservice/session/login 换 sessionid，
   * 存进 sessionStorage 供后续 /api/ 请求当 X-Token。只凭 loginIn 下发的
   * JSESSIONID 调 getSessionUser 会 401——因为 API 会话尚未建立。
   * （SPA app.js 模块 uJl2 的 d 函数；上海直连探针 2026-12-09 实测：
   * 换取前 getSessionUser 401，换取后 200 且返回 sessionid，课表 28 门。）
   *
   * 换取成功返回 {sessionId, uid?, aesKey?, aesIv?}，失败返回 null（不抛错，
   * 调用方记日志后继续：同步的 getSessionUser + 重跑登录会再试一次）。
   */
  private static async exchangeSsoTokenForApiSession(
    jar: SessionCookieJar,
    ssologinUrl: string
  ): Promise<{ sessionId: string; uid?: string; aesKey?: string; aesIv?: string } | null> {
    const token = parseSsoTokenFromUrl(ssologinUrl);
    if (!token) {
      recordLoginDiag('sso-token', 'ssologin URL 未含完整 token 三参数（uid/token/ts），不换 sessionid');
      return null;
    }
    try {
      const cookie = jar.getCookieHeaderForUrl(SESSION_LOGIN_URL);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cookie) headers.Cookie = cookie;
      const res = await HttpClient.request<unknown>(SESSION_LOGIN_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(token),
        disableRedirects: true,
        skipStoredCookies: true,
        timeout: LOGIN_TIMEOUT_MS,
      });
      jar.ingestHeaders(res.headers, res.rawHeaders, SESSION_LOGIN_URL);
      const parsed = classifySessionLoginResponse(res.data);
      if (parsed.code !== 200 || !parsed.sessionId) {
        recordLoginDiag(
          'sso-token',
          `token 换 sessionid 未成功（status=${res.status} code=${parsed.code ?? '(无)'} sessionid=${parsed.sessionId ? '已返回' : '未返回'}）`
        );
        return null;
      }
      recordLoginDiag(
        'sso-token',
        `token 换 sessionid 成功（code=200 sessionid=已返回 uid=${parsed.uid ? '已返回' : '未返回'}）`
      );
      return {
        sessionId: parsed.sessionId,
        uid: parsed.uid,
        aesKey: parsed.aesKey,
        aesIv: parsed.aesIv,
      };
    } catch (e) {
      recordLoginDiag(
        'sso-token',
        `token 换 sessionid 调用失败：${e instanceof Error ? e.message : String(e)}`
      );
      return null;
    }
  }

  /**
   * 程序化登录入口（防并发重入）：已有登录在进行时直接复用其结果，
   * 不再开第二次登录。否则第二次登录开头的清空会清掉第一次刚建好的
   * 1 系统会话，且第二次的 SSO 步未必能再拿到 JSESSIONID，导致同步 401。
   */
  static async login(options: { syncAfterLogin?: boolean } = {}): Promise<CasLoginResult> {
    if (this.inFlightLoginPromise) {
      return this.inFlightLoginPromise;
    }
    this.inFlightLoginPromise = this.runLogin(options);
    try {
      return await this.inFlightLoginPromise;
    } finally {
      this.inFlightLoginPromise = null;
    }
  }

  /**
   * 完整执行 IAM 程序化登录并将多域会话持久化到 CookieStorageService 与原生 Cookie 容器
   */
  private static async runLogin(options: { syncAfterLogin?: boolean } = {}): Promise<CasLoginResult> {
    const credentials = await CredentialsService.load();
    if (!credentials) {
      return {
        status: 'no_credentials',
        message: '尚未保存统一身份认证凭证，请先填写学号/工号与密码。',
      };
    }

    // a. 先清除 iam / all / 1 三个域的过期旧会话，防止把不完整会话带入登录流程
    await CookieStorageService.clearDomainsAndNativeCookies([...LOGIN_DOMAINS]);

    const jar = new SessionCookieJar();

    try {
      // b. GET all.tongji.edu.cn，手动跟随跳转直到 ActionAuthChain 登录页。
      // 若入口不可达或返回的不是登录页（例如一网通办在某些网络下很慢/超时），
      // 退到直接构造 IAM 登录页 URL（entityId 已知，authnLcKey 用 fresh UUID），
      // 不再依赖一网通办的跳转链。
      let loginPageUrl = '';
      let loginPageHtml = '';
      let parsedPage: ParsedIamLoginPage | null = null;
      try {
        const entryStep = await this.followRedirectsManually(PORTAL_ENTRY_URL, jar, {
          stopAtUrlSubstring: 'ActionAuthChain',
        });

        loginPageUrl = entryStep.url;
        loginPageHtml = typeof entryStep.data === 'string' ? entryStep.data : '';

        if (entryStep.status >= 300 && entryStep.status < 400) {
          const loginRes = await this.followRedirectsManually(loginPageUrl, jar);
          loginPageUrl = loginRes.url;
          loginPageHtml = typeof loginRes.data === 'string' ? loginRes.data : '';
        }

        parsedPage = parseIamLoginPage(loginPageHtml, loginPageUrl);
      } catch (entryErr) {
        console.warn(
          '[CasLogin] portal entry login page unavailable, falling back to direct IAM URL',
          entryErr
        );
        const directUrl = `${IAM_LOGIN_BASE_URL}?entityId=${IAM_ENTITY_ID_ALL}&authnLcKey=${generateAuthnLcKey()}`;
        const directRes = await this.followRedirectsManually(directUrl, jar);
        loginPageUrl = directRes.url;
        loginPageHtml = typeof directRes.data === 'string' ? directRes.data : '';
        parsedPage = parseIamLoginPage(loginPageHtml, loginPageUrl);
      }
      if (parsedPage.captchaRequired) {
        recordLoginDiag('login-page', `需要验证码 url=${loginPageUrl}`);
        return {
          status: 'needs_captcha',
          message: '当前需要输入图形验证码，请在统一身份认证页面中手动完成登录。',
        };
      }
      recordLoginDiag(
        'login-page',
        `已解析 action=${parsedPage.actionUrl} entityId=${parsedPage.entityId} jar=[${jarSummary(jar)}]`
      );

      // c–f. 提交账号密码到 AuthnEngine（取公钥、加密、POST、分类、跟随 OAuth2 SSO 端点）。
      const authnResult = await this.submitAuthnEngineLogin(
        parsedPage,
        loginPageUrl,
        jar,
        credentials
      );
      if (authnResult.status !== 'authenticated') {
        return {
          status: authnResult.status,
          message: authnResult.message,
        } as CasLoginResult;
      }

      // g. 认证通过后带着 IAM 会话手动跟随 1.tongji.edu.cn/workbench（经 /ssologin）
      let workbenchStep = await this.followRedirectsManually(WORKBENCH_URL, jar, {
        followHtmlAutoForms: true,
      });

      // 若第一次访问直接跳回未完成授权的登录页，尝试回跳一次门户完成 IAM 会话定型后再访问工作台
      if (
        workbenchStep.url.includes('ActionAuthChain') &&
        typeof workbenchStep.data === 'string' &&
        workbenchStep.data.includes('authen1Form')
      ) {
        await this.followRedirectsManually(PORTAL_ENTRY_URL, jar, {
          followHtmlAutoForms: true,
        });
        workbenchStep = await this.followRedirectsManually(WORKBENCH_URL, jar, {
          followHtmlAutoForms: true,
        });
      }

      const finalHost = CookieStorageService.extractDomainFromUrl(workbenchStep.url);
      const isWorkbenchReady =
        workbenchStep.status === 200 &&
        finalHost === '1.tongji.edu.cn' &&
        !isIamOrCasLoginResponse(
          workbenchStep.url,
          workbenchStep.status,
          workbenchStep.headers,
          workbenchStep.data
        );

      if (!isWorkbenchReady) {
        recordLoginDiag(
          'workbench',
          `未就绪 status=${workbenchStep.status} finalUrl=${workbenchStep.url} jar=[${jarSummary(jar)}]`
        );
        return {
          status: 'failed',
          message: '统一身份认证后未能进入 1.tongji.edu.cn 工作台，请重试或手动登录。',
        };
      }
      recordLoginDiag(
        'workbench',
        `就绪 status=${workbenchStep.status} finalUrl=${workbenchStep.url} jar=[${jarSummary(jar)}]`
      );

      // h. 经 1 系统 SSO 入口（/api/ssoservice/system/loginIn）建立 1.tongji.edu.cn 自有会话。
      // 工作台 GET 只返回 SPA 壳、不下发 1 系统会话 Cookie；而 1 系统的 /api/
      // （含 getSessionUser、currentTermCalendar）只认 1 系统自有会话，缺了它一律 401。
      // loginIn 会 302 到 IAM OAuth2 授权（client_id=SYS20230001），IAM 凭已有会话发授权码
      // 回跳 loginIn 回调，1 系统据此下发会话 Cookie 并跳回 SPA。拿到它之后才算真正能调 /api/。
      // 注意：SYS20230075 的 IAM 会话不会自动授权 SYS20230001——真机证实授权会停在
      // ActionAuthChain 登录页（200 + authen1Form），必须再提交一次账号密码才能完成
      // 1 系统的授权码交换；只跟随跳转而不 POST 的话，JSESSIONID 虽下发但会话未认证，
      // getSessionUser 仍会 401。
      // B 块：SSO 步撞上验证码/二次认证时记下明确状态，保存已有会话后返回该状态
      // 之前只记一条日志就当登录成功，同步随后悄悄 401。
      let ssoNeedsManualAuth: {
        status: 'needs_captcha' | 'needs_mfa';
        message: string;
      } | null = null;
      // loginIn 的最终落地 URL（ssologin?token=...&uid=...&ts=...），try 块外也要用
      // （SSO token 换 sessionid），放 try 外声明。
      let ssoFinalUrl = '';
      try {
        let ssoStep = await this.followRedirectsManually(ONE_SYSTEM_SSO_LOGIN_IN_URL, jar, {
          followHtmlAutoForms: true,
        });
        ssoFinalUrl = ssoStep.url;
        recordLoginDiag(
          'sso-1系统',
          `跟随 loginIn finalUrl=${ssoStep.url} status=${ssoStep.status} jar=[${jarSummary(jar)}]`
        );
        // 若停在 IAM 登录页（需为 1 系统单独认证），解析表单并提交一次账号密码，
        // 再跟随 POST 的跳转目标（1 系统回调）完成授权码交换。
        if (
          ssoStep.status === 200 &&
          ssoStep.url.includes('ActionAuthChain') &&
          typeof ssoStep.data === 'string' &&
          ssoStep.data.includes('authen1Form')
        ) {
          const ssoPage = parseIamLoginPage(ssoStep.data, ssoStep.url);
          if (ssoPage.captchaRequired) {
            // 绝不提交账号密码消耗重试次数：返回明确状态走手动兜底。
            recordLoginDiag('sso-1系统', '1 系统授权需要验证码，未提交账号密码');
            ssoNeedsManualAuth = {
              status: 'needs_captcha',
              message:
                '1 系统授权需要图形验证码，自动登录已暂停（未提交账号密码）。请在弹出的页面中手动完成验证，完成后将自动继续同步。',
            };
          } else {
            recordLoginDiag(
              'sso-1系统',
              `需为 1 系统单独认证 entityId=${ssoPage.entityId}，提交账号密码`
            );
            const ssoAuthn = await this.submitAuthnEngineLogin(
              ssoPage,
              ssoStep.url,
              jar,
              credentials
            );
            if (ssoAuthn.status === 'authenticated') {
              if (ssoAuthn.postLocation) {
                ssoStep = await this.followRedirectsManually(ssoAuthn.postLocation, jar, {
                  followHtmlAutoForms: true,
                });
                ssoFinalUrl = ssoStep.url;
              }
              recordLoginDiag(
                'sso-1系统',
                `会话建立 finalUrl=${ssoStep.url} status=${ssoStep.status} jar=[${jarSummary(jar)}]`
              );
            } else if (ssoAuthn.status === 'needs_captcha' || ssoAuthn.status === 'needs_mfa') {
              // 1 系统认证同样可能要求验证码/二次认证：保存已有会话后返回明确状态，
              // 不当作登录成功，也不继续跑同步。
              recordLoginDiag(
                'sso-1系统',
                `1 系统认证需要手动完成 status=${ssoAuthn.status}，保存会话后返回该状态走手动兜底`
              );
              ssoNeedsManualAuth = {
                status: ssoAuthn.status,
                message:
                  ssoAuthn.status === 'needs_captcha'
                    ? '1 系统授权需要图形验证码，自动登录已暂停（未提交账号密码）。请在弹出的页面中手动完成验证，完成后将自动继续同步。'
                    : '1 系统授权需要二次认证，自动登录已暂停。请在弹出的页面中手动完成验证，完成后将自动继续同步。',
              };
            } else {
              recordLoginDiag(
                'sso-1系统',
                `1 系统认证未通过 status=${ssoAuthn.status}，同步时 getSessionUser 会再试一次`
              );
            }
          }
        } else {
          ssoFinalUrl = ssoStep.url;
          recordLoginDiag(
            'sso-1系统',
            `会话建立 finalUrl=${ssoStep.url} status=${ssoStep.status} jar=[${jarSummary(jar)}]`
          );
        }
      } catch (ssoErr) {
        // SSO 建会失败不阻断登录本身（工作台已就绪）；同步时 getSessionUser 会再试一次。
        recordLoginDiag(
          'sso-1系统',
          `失败：建立 1 系统会话失败：${ssoErr instanceof Error ? ssoErr.message : String(ssoErr)} jar=[${jarSummary(jar)}]`
        );
      }

      // SSO token 换 API 会话：loginIn 落到的 /ssologin?token=...&uid=...&ts=...
      // 必须再 POST /api/sessionservice/session/login 换 sessionid，否则
      // getSessionUser 401（只凭 loginIn 的 JSESSIONID 不够）。换取成功后
      // 直接写入 TongjiApiSession，供同步当 X-Token；换取失败不阻断登录，
      // 同步的 getSessionUser + 重跑登录会再试一次。
      if (ssoFinalUrl.includes('/ssologin')) {
        const exchanged = await this.exchangeSsoTokenForApiSession(jar, ssoFinalUrl);
        if (exchanged) {
          try {
            const { TongjiApiSession } = await import('@/services/tongjiApiSession');
            await TongjiApiSession.adoptSession(exchanged);
          } catch (adoptErr) {
            recordLoginDiag(
              'sso-token',
              `换取的 sessionid 写入 TongjiApiSession 失败：${adoptErr instanceof Error ? adoptErr.message : String(adoptErr)}`
            );
          }
        }
      }

      // 写入 CookieStorageService 并同步到原生 Cookie 容器
      const domainCookieMaps = jar.getDomainCookieMaps();
      const savedDomains: string[] = [];

      for (const [domain, cookieMap] of Object.entries(domainCookieMaps)) {
        if (!isTrustedCampusHost(domain) || Object.keys(cookieMap).length === 0) {
          continue;
        }
        const rawCookie = CookieStorageService.serializeCookies(cookieMap);
        const entries = jar.getDomainCookieEntries(domain);
        // B 块：记录每条 Cookie 的原始 Expires（服务端下发值；会话 Cookie 没有）。
        // 同步进原生容器时会话 Cookie 会被补远期 expires（2031），但持久化记录
        // 只存原始值，过期判断以原始值为准。
        const cookieExpires: Record<string, string> = {};
        for (const c of entries) {
          if (c.expires) cookieExpires[c.name] = c.expires;
        }
        await CookieStorageService.saveDomainSession(
          domain,
          rawCookie,
          undefined,
          credentials.username,
          { replace: true, cookieExpires }
        );

        await CookieStorageService.syncCookieEntriesToNativeStore(
          `https://${domain}`,
          entries.map((c) => ({
            name: c.name,
            value: c.value,
            path: c.path,
            // 把原始 expires 带过去（有原始值的用原始值；会话 Cookie 由同步函数
            // 补远期日期，避免 iOS 空 expires= 丢 Cookie）；原始记录已单独持久化。
            expires: c.expires,
          }))
        );
        savedDomains.push(domain);
      }

      // 1.tongji.edu.cn 的自有会话 Cookie 由上一步 SSO 入口（loginIn）下发：
      // 工作台 GET 本身不下发它，但 loginIn 回调会。同步 /api/（getSessionUser、
      // currentTermCalendar 等）只认 1 系统自有会话，所以这里要求它存在；
      // 若 loginIn 未能建会，同步时会再试一次（见 TongjiApiSession）。
      // Web 端 fetch 不向 JS 暴露 Set-Cookie（forbidden header），jar 永远是空的，
      // savedDomains 也就永远是空数组；但浏览器会凭 credentials:'include' 自动持有
      // 代理改写后的会话 Cookie，走到这里即视为会话已由浏览器持有，不用 jar 校验。
      // 该校验只在原生端生效：原生端 jar 能拿到 Set-Cookie，jar 为空说明会话确实没建立。
      if (!savedDomains.includes('iam.tongji.edu.cn') && Capacitor.isNativePlatform()) {
        recordLoginDiag('save-cookies', `失败：已保存域=[${savedDomains.join(',') || '(无)'}]，缺 IAM 会话 jar=[${jarSummary(jar)}]`);
        return {
          status: 'failed',
          message: '未能保存统一身份认证的会话，请重试或手动登录。',
        };
      }
      if (!savedDomains.includes('iam.tongji.edu.cn')) {
        recordLoginDiag('save-cookies', 'Web 端跳过 jar 校验：fetch 不暴露 Set-Cookie，jar 为空不代表无会话，会话由浏览器凭 credentials 自动持有');
      }
      if (!savedDomains.includes('1.tongji.edu.cn')) {
        recordLoginDiag('save-cookies', '提示：1.tongji.edu.cn 未下发自有 Cookie（SSO 入口未建会），同步时 getSessionUser 会再试一次');
      }
      recordLoginDiag('save-cookies', `成功：已保存域=[${savedDomains.join(',')}]`);

      // B 块：SSO 步撞上验证码/二次认证时，
      // 这里返回明确状态（不跑同步），TabsPage 随即提示稍后重试。
      if (ssoNeedsManualAuth) {
        return {
          status: ssoNeedsManualAuth.status,
          message: ssoNeedsManualAuth.message,
          domains: savedDomains,
        };
      }

      let syncResult: CampusSyncResult | undefined;
      if (options.syncAfterLogin) {
        const { CampusSyncService } = await import('./campusSync');
        syncResult = await CampusSyncService.syncAllAfterLogin({ skipSessionCheck: true });
      }

      return {
        status: 'success',
        message: '统一身份认证登录成功',
        domains: savedDomains,
        syncResult,
      };
    } catch (err: unknown) {
      if (
        err instanceof HttpClientError &&
        err.code === 'NETWORK_ERROR' &&
        !Capacitor.isNativePlatform()
      ) {
        return {
          status: 'web_unsupported',
          message: '浏览器预览环境受跨域限制，无法在后台直连统一身份认证；请在手机客户端中运行自动登录。',
        };
      }

      return {
        status: 'failed',
        message: err instanceof Error && err.message ? err.message : '自动登录失败，请检查账号密码或校园网连接。',
      };
    }
  }

  /**
   * 校验当前保存的 1.tongji.edu.cn 会话是否仍然有效（B 块）。
   *
   * 旧逻辑只看工作台 GET 返回 200 且不是登录页就判有效，但工作台是 Vue SPA 壳，
   * 未登录也返回 200，失效会被误判为有效。现在调一次真正需要认证的接口
   * getSessionUser：只有它返回 sessionid 才算 1 系统会话真正有效。
   * 网络错误与无法证明失效的接口异常返回 networkError，由调用方按网络问题处理，
   * 绝不因此清空会话、重跑登录。
   */
  static async verifyWorkbenchSession(): Promise<{
    valid: boolean;
    networkError?: boolean;
    reason?: string;
  }> {
    // 本地已保存域只是原生端的快捷判断：原生端 jar 能拿到 Set-Cookie，
    // 没存过 1 系统会话就不用发请求。Web 端 fetch 不暴露 Set-Cookie，
    // 本地永远没有已保存域，会话有效性只能凭浏览器 Cookie 实测 getSessionUser
    // 判定，所以 Web 端跳过这步前置检查，直接走下面的 HTTP 校验。
    if (Capacitor.isNativePlatform()) {
      const session = await CookieStorageService.getDomainSession('1.tongji.edu.cn');
      if (!session || Object.keys(session.cookies || {}).length === 0) {
        return { valid: false, reason: '本地无 1.tongji.edu.cn 会话' };
      }
    }

    try {
      // 不带缓存的 X-Token：校验应凭 Cookie 会话本身，缓存的 sessionid 可能已过期，
      // 带上它可能让服务端直接 401，把“API 会话过期”误判成“Cookie 会话失效”。
      const res = await HttpClient.request<string | object>(
        `${TONGJI1_ENDPOINTS.baseUrl}${TONGJI1_ENDPOINTS.sessionUserApi}`,
        { method: 'GET', params: { t: Date.now() }, skipApiSession: true }
      );
      const check = classifySessionUserResponse(res.status, res.data, res.headers);
      if (check.outcome === 'valid') {
        return { valid: true };
      }
      if (check.outcome === 'invalid') {
        return { valid: false, reason: check.reason };
      }
      // unknown：接口异常（非 401 的 HTTP 状态）——无法证明会话失效，
      // 按网络问题处理：不清空、不重登，只报失败，由调用方决定是否重试。
      return { valid: false, networkError: true, reason: check.reason };
    } catch (err: unknown) {
      if (err instanceof HttpClientError && (err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT')) {
        return { valid: false, networkError: true, reason: err.message };
      }
      return {
        valid: false,
        reason: err instanceof Error ? err.message : '会话校验失败',
      };
    }
  }

  /**
   * 同步前校验会话；若失效且本地已保存凭证，自动清空旧会话并重跑一次程序化登录（防并发重入）
   */
  static async ensureValidSession(): Promise<CasLoginResult> {
    if (this.inFlightEnsurePromise) {
      return this.inFlightEnsurePromise;
    }

    this.inFlightEnsurePromise = (async () => {
      // 若已有登录在进行（例如启动自动登录与手动同步同时触发），先等它完成再校验，
      // 不要在它进行中清空会话并发起第二次登录——第二次登录会清掉第一次刚建好的
      // 1 系统会话，且未必能再拿到 JSESSIONID。
      if (this.inFlightLoginPromise) {
        await this.inFlightLoginPromise;
        const recheck = await this.verifyWorkbenchSession();
        if (recheck.valid) {
          return { status: 'success', message: '当前会话有效' };
        }
      }

      const check = await this.verifyWorkbenchSession();
      if (check.valid) {
        return { status: 'success', message: '当前会话有效' };
      }

      if (check.networkError && !Capacitor.isNativePlatform()) {
        return {
          status: 'web_unsupported',
          message: '浏览器预览环境受跨域限制，无法直连校内系统。',
        };
      }

      if (check.networkError) {
        return {
          status: 'failed',
          message: check.reason || '网络连接失败，请检查校园网或 VPN 后重试。',
        };
      }

      // 会话已失效：先清除旧会话
      await CookieStorageService.clearDomainsAndNativeCookies([...LOGIN_DOMAINS]);
      // B 块：缓存的 1 系统 API 会话（sessionid，内存 + Preferences）同样清掉：
      // 只清 Cookie 不清它，下次同步会先拿旧 sessionid 调 /api/，白白 401 一次才重建。
      // 动态 import 避免与 tongjiApiSession 的静态循环依赖（它 import casLogin）。
      try {
        const { TongjiApiSession } = await import('./tongjiApiSession');
        await TongjiApiSession.clear();
      } catch {
        // API 会话清理失败不阻断重登录；/api/ 401 重试仍会重建
      }

      const hasSaved = await CredentialsService.hasSaved();
      if (!hasSaved) {
        return {
          status: 'no_credentials',
          message: check.reason || '登录会话已过期且未保存凭证，请重新填写或手动登录。',
        };
      }

      return this.login({ syncAfterLogin: false });
    })();

    try {
      return await this.inFlightEnsurePromise;
    } finally {
      this.inFlightEnsurePromise = null;
    }
  }
}
