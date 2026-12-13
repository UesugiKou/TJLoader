import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';

/**
 * 在外部浏览器打开链接（2026-12-12 沙箱下线后校园服务改为网址导航）。
 *
 * 背景：@capacitor/browser 的 Browser.open 打开的是应用内系统浏览器页
 * （iOS SFSafariViewController / Android Custom Tab），不是外部 Safari/Chrome
 * ——这是插件的设计行为，与侧载无关。用户要求真·外部打开，故原生端降级顺序：
 * 1. window.open(url, '_system')：Capacitor WebView 把无目标 frame 的
 *    window.open 交给系统（iOS UIApplication.open / Android ACTION_VIEW），
 *    在外部浏览器打开。@capacitor/app 6.x 已无 App.openUrl，故不用它。
 * 2. Browser.open：_system 抛错时的降级（应用内系统浏览器页，至少能打开）。
 * 3. window.open(url, '_blank', 'noopener')：最后兜底。
 * Web/Electron 直接走第 3 步（新标签页 / 系统浏览器，由宿主决定）。
 */

export type ExternalOpenStrategy = 'system' | 'browser-plugin' | 'blank';

/** 外部打开的策略顺序（纯函数，便于离线断言降级顺序）。 */
export function externalOpenStrategies(isNative: boolean): ExternalOpenStrategy[] {
  return isNative ? ['system', 'browser-plugin', 'blank'] : ['blank'];
}

/** 是否为可打开的 http(s) 链接（纯函数）。 */
export function isOpenableExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!isOpenableExternalUrl(trimmed)) {
    return;
  }

  const strategies = externalOpenStrategies(Capacitor.isNativePlatform());
  for (const strategy of strategies) {
    try {
      if (strategy === 'system') {
        window.open(trimmed, '_system');
        return;
      }
      if (strategy === 'browser-plugin') {
        await Browser.open({ url: trimmed });
        return;
      }
      window.open(trimmed, '_blank', 'noopener');
      return;
    } catch (err) {
      console.warn(`[externalBrowser] ${strategy} 打开失败，降级到下一策略:`, err);
    }
  }
}
