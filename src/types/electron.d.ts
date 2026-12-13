/**
 * 渲染层调用 `window.tjElectron` 时的类型声明。
 *
 * 来源：`electron/renderer.d.ts` 的复制（import 路径按本文件位置调整）。
 * 类型本身以 `electron/preload.ts` 的 TjElectronApi 与
 * `electron/directFetch.ts` 的 DirectFetchOptions/DirectFetchResult 为准，
 * 单一来源，避免两份接口定义漂移。
 */

import type { DirectFetchOptions, DirectFetchResult } from '../../electron/directFetch';
import type { TjElectronApi } from '../../electron/preload';

export type { DirectFetchOptions, DirectFetchResult, TjElectronApi };

declare global {
  interface Window {
    /** 桌面端（Electron）环境下存在；网页与移动端不存在。 */
    tjElectron?: TjElectronApi;
  }
}
