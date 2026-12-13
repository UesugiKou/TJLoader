/**
 * 直连请求桥的内存 Cookie Jar（Electron 主进程专用）。
 *
 * 只服务 *.tongji.edu.cn（白名单由 main.ts 强制），因此 jar 里永远不会出现外域 Cookie。
 * 只做最小够用的 RFC 6265 子集：
 * - 解析 Set-Cookie：Expires / Max-Age / Domain / Path / Secure / HttpOnly
 * - 请求时按域名（精确或父域）、路径前缀、过期时间匹配
 * - 会话 Cookie（无 Expires/Max-Age）只活在内存里，进程退出即丢弃
 *
 * 注意：这里存的是 Cookie 值，但主进程永不把 Cookie 值写进日志；
 * IPC 返回给渲染层时也只给 set-cookie 条数，不给值（见 main.ts）。
 */

export interface StoredCookie {
  name: string;
  value: string;
  /** 生效域名（小写，不带前导点）。 */
  domain: string;
  /** 精确域名才生效（无 Domain 属性时）；有 Domain 属性时允许子域。 */
  hostOnly: boolean;
  path: string;
  /** 过期时刻（毫秒时间戳）；null 表示会话 Cookie。 */
  expiresAt: number | null;
  secure: boolean;
}

function parseSetCookie(header: string, defaultDomain: string, defaultPath: string): StoredCookie | null {
  const parts = header.split(';');
  const first = parts[0].trim();
  const eq = first.indexOf('=');
  if (eq <= 0) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name) return null;

  const cookie: StoredCookie = {
    name,
    value,
    domain: defaultDomain.toLowerCase(),
    hostOnly: true,
    path: defaultPath,
    expiresAt: null,
    secure: false,
  };

  for (const rawAttr of parts.slice(1)) {
    const attr = rawAttr.trim();
    const attrEq = attr.indexOf('=');
    const key = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const val = attrEq === -1 ? '' : attr.slice(attrEq + 1).trim();
    switch (key) {
      case 'expires': {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) cookie.expiresAt = t;
        break;
      }
      case 'max-age': {
        const secs = Number.parseInt(val, 10);
        if (!Number.isNaN(secs)) cookie.expiresAt = Date.now() + secs * 1000;
        break;
      }
      case 'domain': {
        const d = val.replace(/^\./, '').toLowerCase();
        if (d) {
          cookie.domain = d;
          cookie.hostOnly = false;
        }
        break;
      }
      case 'path':
        if (val.startsWith('/')) cookie.path = val;
        break;
      case 'secure':
        cookie.secure = true;
        break;
      default:
        break;
    }
  }
  return cookie;
}

/** 默认 Cookie 路径：请求路径去掉最后一个 / 段（RFC 6265 5.1.4）。 */
export function defaultCookiePath(requestPath: string): string {
  if (!requestPath.startsWith('/')) return '/';
  const idx = requestPath.lastIndexOf('/');
  return idx <= 0 ? '/' : requestPath.slice(0, idx);
}

export class MemoryCookieJar {
  private readonly store = new Map<string, Map<string, StoredCookie>>();

  /** 把一条或多条 Set-Cookie 响应头存入 jar（按响应 URL 定默认域名与路径）。 */
  ingest(setCookieHeaders: string[], responseUrl: string): void {
    let url: URL;
    try {
      url = new URL(responseUrl);
    } catch {
      return;
    }
    const defaultPath = defaultCookiePath(url.pathname || '/');
    for (const header of setCookieHeaders) {
      const cookie = parseSetCookie(header, url.hostname, defaultPath);
      if (!cookie) continue;
      // 立即过期的 Cookie = 删除指令。
      if (cookie.expiresAt !== null && cookie.expiresAt <= Date.now()) {
        this.store.get(cookie.domain)?.delete(cookie.name);
        continue;
      }
      let byName = this.store.get(cookie.domain);
      if (!byName) {
        byName = new Map();
        this.store.set(cookie.domain, byName);
      }
      byName.set(cookie.name, cookie);
    }
  }

  /** 生成某 URL 的 Cookie 请求头；无匹配时返回 null。 */
  getCookieHeader(requestUrl: string): string | null {
    let url: URL;
    try {
      url = new URL(requestUrl);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const path = url.pathname || '/';
    const now = Date.now();
    const matched: StoredCookie[] = [];

    for (const [domain, byName] of this.store) {
      for (const cookie of byName.values()) {
        if (cookie.expiresAt !== null && cookie.expiresAt <= now) continue;
        if (cookie.secure && url.protocol !== 'https:') continue;
        const domainOk = cookie.hostOnly
          ? host === domain
          : host === domain || host.endsWith(`.${domain}`);
        if (!domainOk) continue;
        if (!path.startsWith(cookie.path)) continue;
        matched.push(cookie);
      }
    }

    if (matched.length === 0) return null;
    // 路径越长越靠前（RFC 6265 5.4 建议的顺序）。
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  /** 调试/测试用：当前保存的 Cookie 条数（不暴露值）。 */
  get size(): number {
    let n = 0;
    for (const byName of this.store.values()) n += byName.size;
    return n;
  }

  clear(): void {
    this.store.clear();
  }

  /**
   * 序列化未过期 Cookie（含会话 Cookie）供主进程加密落盘、重启恢复登录态。
   * 返回副本，调用方不得把值写进日志。
   */
  serialize(now: number = Date.now()): StoredCookie[] {
    const out: StoredCookie[] = [];
    for (const byName of this.store.values()) {
      for (const cookie of byName.values()) {
        if (cookie.expiresAt !== null && cookie.expiresAt <= now) continue;
        out.push({ ...cookie });
      }
    }
    return out;
  }

  /**
   * 从持久化数据恢复：逐项校验形状，丢弃已过期与非白名单域名
   * （isAllowedDomain 由主进程传入生产白名单判定）。返回恢复条数。
   */
  restore(
    cookies: unknown,
    isAllowedDomain: (domain: string) => boolean,
    now: number = Date.now()
  ): number {
    if (!Array.isArray(cookies)) return 0;
    let restored = 0;
    for (const raw of cookies) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const c = raw as Record<string, unknown>;
      if (typeof c.name !== 'string' || !c.name) continue;
      if (typeof c.value !== 'string') continue;
      if (typeof c.domain !== 'string' || !c.domain) continue;
      const domain = c.domain.replace(/^\./, '').toLowerCase();
      if (!isAllowedDomain(domain)) continue;
      const expiresAt =
        typeof c.expiresAt === 'number' && Number.isFinite(c.expiresAt)
          ? c.expiresAt
          : null;
      if (expiresAt !== null && expiresAt <= now) continue;
      const cookie: StoredCookie = {
        name: c.name,
        value: c.value,
        domain,
        hostOnly: c.hostOnly !== false,
        path: typeof c.path === 'string' && c.path.startsWith('/') ? c.path : '/',
        expiresAt,
        secure: c.secure === true,
      };
      let byName = this.store.get(domain);
      if (!byName) {
        byName = new Map();
        this.store.set(domain, byName);
      }
      byName.set(cookie.name, cookie);
      restored += 1;
    }
    return restored;
  }
}
