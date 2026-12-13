/**
 * 外部打开白名单（Electron 主进程专用，纯函数可单测）。
 *
 * 关键网址导航、课程回放深链等经 window.open(_blank) 触发主进程
 * setWindowOpenHandler，校验通过后 shell.openExternal 走系统浏览器；
 * 非白名单一律拒绝（不打开裸 Electron 窗口，也不外开任意站点）。
 * 白名单：同济域名（含子域）+ TJLoader 自托管站（更新下载页）。
 */

import { isTongjiHost } from './directFetch';

const ALLOWED_EXACT_HOSTS = new Set(['tjloader.uesugikou.uk']);

/** 是否允许在系统浏览器打开该 URL（仅 http/https + 白名单域名）。 */
export function isAllowedExternalUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  return isTongjiHost(host) || ALLOWED_EXACT_HOSTS.has(host);
}
