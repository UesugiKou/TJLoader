/**
 * 校园信任域判定与明文 http 升级。
 *
 * 原位于 services/sandbox/injectionStub.ts；2026-12-12 内嵌沙箱下线后，
 * 注入桩相关代码已删除，仅保留登录/同步核心仍在用的信任域工具并迁至此处：
 * http.ts / casLogin.ts 用它决定 Cookie 注入范围与重定向升级，
 * serviceCatalog.ts 用它校验目录条目域名。
 */

const TONGJI_ROOT_DOMAIN = 'tongji.edu.cn';

/**
 * 判断主机名是否严格属于 *.tongji.edu.cn 信任边界
 */
export function isTrustedCampusHost(hostname: string): boolean {
  if (!hostname || typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  return host === TONGJI_ROOT_DOMAIN || host.endsWith(`.${TONGJI_ROOT_DOMAIN}`);
}

/**
 * 严格校验 URL 是否属于 *.tongji.edu.cn 官方域名（仅允许 http / https 协议）
 * 遵循 network_security_config.xml：绝不放行 javascript:/data:/file: 等非 HTTP(S) 协议或伪造子串。
 */
export function isKnownCampusDomain(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const trimmed = url.trim();
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    return isTrustedCampusHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * 信任域内的明文 http 升级为 https（真机 ATS 修复）。
 * 1 系统 loginIn 会 302 到 http://1.tongji.edu.cn/ssologin（服务端行为）；
 * iOS 原生网络层执行 ATS、拒绝明文 http，Node 则放行，所以上海/Node 验证
 * 全通过、真机却在同一步失败。逐跳跟随时对 *.tongji.edu.cn 的 http 目标
 * 一律先升级再请求。非信任域、非 http 协议、非法输入一律原样返回，绝不改写。
 */
export function upgradeHttpToHttpsForCampus(url: string): string {
  if (!url || typeof url !== 'string') return url;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:') return url;
    if (!isTrustedCampusHost(parsed.hostname)) return url;
    parsed.protocol = 'https:';
    // http 默认端口 80 升到 https 后无意义（会变成 https://host:80/），清掉。
    if (parsed.port === '80') parsed.port = '';
    return parsed.toString();
  } catch {
    return url;
  }
}
