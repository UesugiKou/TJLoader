import { Capacitor, CapacitorCookies } from '@capacitor/core';
import { StorageService } from './storage';
import { isKnownCampusDomain, isTrustedCampusHost } from './campusHost';

/**
 * 本地会话 Cookie 存储（登录/同步核心 machinery）。
 *
 * 原位于 services/sandbox/cookieStorage.ts；2026-12-12 内嵌沙箱下线后，
 * 沙箱专用方法（全域注入计划、原生容器回捕等）已删除，登录链保存域会话、
 * http.ts 自动注入已存 Cookie、原生容器同步等核心部分保留并迁至此处。
 */

/** 单个域的已保存会话（按子域名隔离持久化于设备本地）。 */
export interface DomainSession {
  domain: string;           // 例如: 1.tongji.edu.cn, all.tongji.edu.cn
  systemName: string;       // 例如: 教学管理信息系统, 一网通办门户
  rawCookie: string;        // 完整拼接 Cookie 字符串: "JSESSIONID=...; route=..."
  cookies: Record<string, string>; // 解析出的键值对
  /** 每条 Cookie 的原始 Expires（服务端下发值，如 "Fri, 31 Dec 2027 23:59:59 GMT"；
   * 会话 Cookie 无此项）。同步进原生容器时会话 Cookie 会被补远期 expires（2031），
   * 该补值只存在于原生容器、不写入此处；过期判断一律以这里的原始值为准（B 块）。 */
  cookieExpires?: Record<string, string>;
  capturedAt: number;       // 截获时间戳
  expiresAt?: number;       // 预估失效时间戳
  lastVerifiedAt?: number;  // 最近一次验证时间
  isValid?: boolean;        // 当前是否有效
  studentId?: string;       // 关联学号（登录链保存时带入）
}

/** 向原生 Cookie 容器同步会话的结果。 */
export interface NativeCookieSyncResult {
  success: boolean;
  method: 'capacitor_cookies' | 'none';
  preservedExistingSession: boolean;
  injectedCount?: number;
  reason?:
    | 'cross_origin'
    | 'untrusted_origin'
    | 'empty_cookies'
    | 'native_cookie_error';
  userMessage?: string;
  technicalDetail?: string;
}

const STORAGE_KEY_DOMAIN_SESSIONS = 'auth_domain_sessions';

/**
 * 按原始 Expires 丢弃已过期的 Cookie（B 块）。
 *
 * - 有原始 expires 且已过当前时间的丢弃，并返回被丢弃的 Cookie 名；
 * - 无 expires 记录的视为会话 Cookie，保留（永不过期）；
 * - 无法解析的 Expires 不误判为过期；
 * - 远期值（如同步进原生容器时补的 2031）本身不会被丢弃——关键是持久化记录
 *   只存原始值，绝不把补过的远期值写回来当作原始 expires。
 * 只保留 cookies 里仍有的 Cookie 名对应的 expires 记录。
 */
export function pruneExpiredCookies(
  cookies: Record<string, string>,
  cookieExpires: Record<string, string> | undefined,
  nowMs: number = Date.now()
): {
  cookies: Record<string, string>;
  cookieExpires?: Record<string, string>;
  dropped: string[];
} {
  if (!cookieExpires || Object.keys(cookieExpires).length === 0) {
    return { cookies, cookieExpires, dropped: [] };
  }
  const dropped: string[] = [];
  const keptCookies: Record<string, string> = {};
  const keptExpires: Record<string, string> = {};
  for (const [name, value] of Object.entries(cookies)) {
    const exp = cookieExpires[name];
    if (exp) {
      const expTs = Date.parse(exp);
      if (Number.isFinite(expTs) && expTs <= nowMs) {
        dropped.push(name);
        continue;
      }
      keptExpires[name] = exp;
    }
    keptCookies[name] = value;
  }
  return {
    cookies: keptCookies,
    cookieExpires: Object.keys(keptExpires).length > 0 ? keptExpires : undefined,
    dropped,
  };
}

/**
 * 本地会话 Cookie 存储服务
 * 严格遵循“零服务端依赖”：按子域名隔离存储 Cookie 与会话凭据，持久化于设备本地。
 */
export class CookieStorageService {
  /**
   * 从 URL 中提取域名规范化字符串 (如 "1.tongji.edu.cn")
   */
  static extractDomainFromUrl(url: string): string {
    try {
      const trimmed = url.trim();
      const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
      const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
      return parsed.hostname.toLowerCase();
    } catch {
      return url.split('/')[0].split(':')[0].toLowerCase();
    }
  }

  /**
   * 根据域名推导默认友好的系统名称（基于精确/后缀匹配，避免子串欺骗）
   */
  static getSystemNameForDomain(domainOrUrl: string): string {
    const domain = this.extractDomainFromUrl(domainOrUrl);
    if (domain === '1.tongji.edu.cn') return '教学管理信息系统 (1.tongji)';
    if (domain === 'all.tongji.edu.cn') return '一网通办门户';
    if (domain === 'iam.tongji.edu.cn') return '统一身份认证 (IAM)';
    if (domain === 'ids.tongji.edu.cn') return '统一身份认证 (CAS)';
    if (domain === 'ecard.tongji.edu.cn') return '校园一卡通与后勤';
    if (domain === 'yjs.tongji.edu.cn') return '研究生管理系统';
    if (domain === 'lib.tongji.edu.cn') return '同济大学图书馆';
    if (isTrustedCampusHost(domain)) return `校内服务 (${domain})`;
    return domain || '未知系统';
  }

  /**
   * 将 Cookie 字符串解析为键值字典
   */
  static parseCookieString(rawCookie: string): Record<string, string> {
    const result: Record<string, string> = {};
    if (!rawCookie || typeof rawCookie !== 'string') return result;

    const pairs = rawCookie.split(';');
    for (const pair of pairs) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (key) {
          result[key] = val;
        }
      }
    }
    return result;
  }

  /**
   * 将键值字典序列化为标准 Cookie 字符串
   */
  static serializeCookies(cookieMap: Record<string, string>): string {
    return Object.entries(cookieMap)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  /**
   * 获取本地保存的所有系统会话
   * B 块：加载时按原始 expires 丢弃已过期的 Cookie（已过期的不再发出、也不再保存）。
   */
  static async getAllDomainSessions(): Promise<Record<string, DomainSession>> {
    const sessions = await StorageService.get<Record<string, DomainSession>>(STORAGE_KEY_DOMAIN_SESSIONS);
    const all = sessions || {};
    let changed = false;
    for (const session of Object.values(all)) {
      if (!session.cookies || Object.keys(session.cookies).length === 0) continue;
      const pruned = pruneExpiredCookies(session.cookies, session.cookieExpires);
      if (pruned.dropped.length > 0) {
        session.cookies = pruned.cookies;
        session.cookieExpires = pruned.cookieExpires;
        session.rawCookie = this.serializeCookies(pruned.cookies);
        changed = true;
      }
    }
    if (changed) {
      await StorageService.set(STORAGE_KEY_DOMAIN_SESSIONS, all);
    }
    return all;
  }

  /**
   * 获取指定域名的会话凭证
   */
  static async getDomainSession(domainOrUrl: string): Promise<DomainSession | null> {
    const domain = this.extractDomainFromUrl(domainOrUrl);
    const sessions = await this.getAllDomainSessions();
    return sessions[domain] || null;
  }

  /**
   * 保存或更新指定域名的会话凭据到本地存储
   * 采用安全合并机制：
   * 1. 仅持久化 *.tongji.edu.cn 信任边界内的会话；
   * 2. 若本次传入的 Cookie 为空，保留已有会话不覆盖，防止静默会话丢失。
   */
  static async saveDomainSession(
    domainOrUrl: string,
    rawCookie: string,
    systemName?: string,
    studentId?: string,
    options?: { replace?: boolean; cookieExpires?: Record<string, string> }
  ): Promise<DomainSession> {
    const domain = this.extractDomainFromUrl(domainOrUrl);
    if (!isTrustedCampusHost(domain)) {
      throw new Error(`拒绝保存非 *.tongji.edu.cn 域名的会话凭证: ${domain}`);
    }

    const sysName = systemName || this.getSystemNameForDomain(domain);
    const newParsed = this.parseCookieString(rawCookie);

    const allSessions = await this.getAllDomainSessions();
    const existing = allSessions[domain];

    // 防止空 Cookie 覆盖已有有效会话造成静默丢失
    if (Object.keys(newParsed).length === 0) {
      if (existing && Object.keys(existing.cookies).length > 0) {
        return existing;
      }
      throw new Error(`未能从 ${domain} 解析出有效的 Cookie 字段`);
    }

    // replace 模式直接替换（用于程序化重新登录后清掉残留键值），否则智能合并 Cookie
    const mergedCookies: Record<string, string> =
      !options?.replace && existing?.cookies
        ? { ...existing.cookies, ...newParsed }
        : newParsed;

    // B 块：合并/替换原始 Expires 记录。重新保存的 Cookie 名以本次为准：
    // 本次带 expires 的记本次值，本次没带的（会话 Cookie，或回捕到的无过期信息
    // 的 Cookie）删掉旧记录，避免拿旧 Expires 误判一条新会话 Cookie 已过期；
    // 未被本次触及的 Cookie 名保留旧记录。随后按原始 expires 丢弃已过期的条目。
    const newExpires = options?.cookieExpires;
    let mergedExpires: Record<string, string> | undefined;
    if (options?.replace) {
      mergedExpires = newExpires ? { ...newExpires } : undefined;
    } else if (existing?.cookieExpires || newExpires) {
      mergedExpires = { ...(existing?.cookieExpires || {}) };
      for (const name of Object.keys(newParsed)) {
        delete mergedExpires[name];
      }
      if (newExpires) Object.assign(mergedExpires, newExpires);
    }
    const pruned = pruneExpiredCookies(mergedCookies, mergedExpires);
    const finalCookies = pruned.cookies;
    const finalExpires = pruned.cookieExpires;

    const mergedRaw = this.serializeCookies(finalCookies);

    const session: DomainSession = {
      domain,
      systemName: sysName,
      rawCookie: mergedRaw,
      cookies: finalCookies,
      cookieExpires: finalExpires,
      capturedAt: Date.now(),
      lastVerifiedAt: Date.now(),
      isValid: true,
      studentId: studentId || existing?.studentId,
    };

    allSessions[domain] = session;
    await StorageService.set(STORAGE_KEY_DOMAIN_SESSIONS, allSessions);

    // 向后兼容 HttpClient 全局 Cookie 缓存 (仅精确匹配教务或统一身份认证域名)
    if (
      domain === '1.tongji.edu.cn' ||
      domain === 'iam.tongji.edu.cn' ||
      domain === 'ids.tongji.edu.cn'
    ) {
      await StorageService.set('auth_cookies', mergedRaw);
    }

    return session;
  }

  /**
   * 保留 Cookie 路径（如 IAM 的 /idp）并写入原生 WebView Cookie Jar
   *
   * 注意：iOS 的 CapacitorCookieManager.setCookie 会把 expires 原样拼进
   * Set-Cookie（`expires=<值>`），不传时拼成空的 `expires=;`，HTTPCookie
   * 解析可能直接丢掉这条 Cookie，导致原生容器里没有会话、URLSession
   * 又覆盖了手动 Cookie 头，POST 发出去缺会话而被拒。所以这里必须给每
   * 条 Cookie 一个有效的 expires：有原始 expires 的用原始值，会话 Cookie
   * 用一个远期日期（登录开始时会 clearAllCookies，不会长期残留）。
   */
  static async syncCookieEntriesToNativeStore(
    url: string,
    entries: Array<{ name: string; value: string; path?: string; expires?: string }>
  ): Promise<NativeCookieSyncResult> {
    if (!isKnownCampusDomain(url)) {
      return {
        success: false,
        method: 'none',
        preservedExistingSession: true,
        reason: 'untrusted_origin',
        userMessage: '目标地址不在 *.tongji.edu.cn 官方信任域内，已阻止同步本地会话凭证。',
      };
    }

    const validEntries = entries.filter((e) => e.name && e.value !== undefined);
    if (validEntries.length === 0) {
      return {
        success: false,
        method: 'none',
        preservedExistingSession: true,
        reason: 'empty_cookies',
        userMessage: '当前域名暂无可注入的本地会话 Cookie。',
      };
    }

    if (!Capacitor.isNativePlatform()) {
      return {
        success: false,
        method: 'none',
        preservedExistingSession: true,
        reason: 'cross_origin',
        userMessage: '当前浏览器环境受同源策略限制，无法向跨域校内页面直接注入原生 Cookie；本地已保存的会话未被清除。',
      };
    }

    try {
      let injectedCount = 0;
      for (const entry of validEntries) {
        await CapacitorCookies.setCookie({
          url,
          key: entry.name,
          value: entry.value,
          path: entry.path || '/',
          // 见上：必须给有效 expires，避免 iOS 拼出空 `expires=;` 丢掉 Cookie
          expires: entry.expires || 'Wed, 01 Jan 2031 00:00:00 GMT',
        });
        injectedCount++;
      }

      return {
        success: true,
        method: 'capacitor_cookies',
        preservedExistingSession: true,
        injectedCount,
      };
    } catch (err: any) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('[CookieStorageService] CapacitorCookies.setCookie failed:', err);
      return {
        success: false,
        method: 'capacitor_cookies',
        preservedExistingSession: true,
        reason: 'native_cookie_error',
        userMessage: '原生 Cookie 容器注入失败，但您本地保存的会话凭证已安全保留。可尝试重试或使用外部浏览器登录。',
        technicalDetail: detail,
      };
    }
  }

  /**
   * 清除指定域名集合的本地保存会话以及原生 Cookie 容器中的残留 Cookie
   */
  static async clearDomainsAndNativeCookies(domains: string[]): Promise<void> {
    const uniqueDomains = Array.from(
      new Set(
        domains
          .map((d) => this.extractDomainFromUrl(d))
          .filter((d) => isTrustedCampusHost(d))
      )
    );
    if (uniqueDomains.length === 0) return;

    const allSessions = await this.getAllDomainSessions();
    let changed = false;
    let touchesGlobalAuth = false;

    for (const domain of uniqueDomains) {
      if (allSessions[domain]) {
        delete allSessions[domain];
        changed = true;
      }
      if (
        domain === '1.tongji.edu.cn' ||
        domain === 'iam.tongji.edu.cn' ||
        domain === 'ids.tongji.edu.cn'
      ) {
        touchesGlobalAuth = true;
      }
    }

    if (changed) {
      await StorageService.set(STORAGE_KEY_DOMAIN_SESSIONS, allSessions);
    }

    if (touchesGlobalAuth) {
      const remainingMain = allSessions['1.tongji.edu.cn']?.rawCookie;
      if (remainingMain) {
        await StorageService.set('auth_cookies', remainingMain);
      } else {
        await StorageService.remove('auth_cookies');
      }
    }

    if (Capacitor.isNativePlatform()) {
      // 必须用 clearAllCookies：IAM 的 SESSION / _idp_authn_lc_key 是 HttpOnly 且 path=/idp，
      // clearCookies({ url }) 底层用 HTTPCookieStorage.cookies(for:) 筛选，只返回 path 为 URL 路径前缀
      // 的 Cookie，裸域名 URL（path=/）永远匹配不到 /idp 路径的 Cookie，旧会话会一直残留在原生容器里，
      // 随后被 URLSession 自动带到登录请求上（入口 GET 无手动 Cookie 头时必然自动附加），
      // 服务端看到残缺会话直接返回“无登录认证用户信息”错误页，登录 POST 也会因会话与 authnLcKey
      // 不匹配被拒（2026-11-26 真机两条错误循环出现的根因）。clearAllCookies 遍历整个共享 Cookie
      // 容器，无路径筛选，是唯一可靠的清法。本地持久化会话（Preferences）不受影响，仍可按需重新注入。
      try {
        await CapacitorCookies.clearAllCookies();
      } catch (err) {
        console.warn('[CookieStorageService] clearAllCookies failed:', err);
      }
    }
  }

  /**
   * 删除指定域名的本地保存会话
   */
  static async removeDomainSession(domainOrUrl: string): Promise<void> {
    const domain = this.extractDomainFromUrl(domainOrUrl);
    const allSessions = await this.getAllDomainSessions();
    if (allSessions[domain]) {
      delete allSessions[domain];
      await StorageService.set(STORAGE_KEY_DOMAIN_SESSIONS, allSessions);
    }
    if (
      domain === '1.tongji.edu.cn' ||
      domain === 'iam.tongji.edu.cn' ||
      domain === 'ids.tongji.edu.cn'
    ) {
      const remainingMain = allSessions['1.tongji.edu.cn']?.rawCookie;
      if (remainingMain) {
        await StorageService.set('auth_cookies', remainingMain);
      } else {
        await StorageService.remove('auth_cookies');
      }
    }
  }

  /**
   * 清空所有本地保存会话
   */
  static async clearAllSessions(): Promise<void> {
    await StorageService.remove(STORAGE_KEY_DOMAIN_SESSIONS);
    await StorageService.remove('auth_cookies');
  }
}
