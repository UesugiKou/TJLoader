/**
 * 渲染层调用 `window.tjElectron` 时的类型声明。
 *
 * 已接线：本文件复制为 `src/types/electron.d.ts`（纳入 tsconfig 的 include），
 * `src/services/http.ts` 在 `window.tjElectron` 存在时走直连桥；凭证存储、
 * 通知、保存对话框等 shim 同样经由这里的 TjElectronApi 类型暴露。
 */

import type { DirectFetchOptions, DirectFetchResult } from './directFetch';
import type { TjElectronApi } from './preload';

export type { DirectFetchOptions, DirectFetchResult, TjElectronApi };

declare global {
  interface Window {
    /** 桌面端（Electron）环境下存在；网页与移动端不存在。 */
    tjElectron?: TjElectronApi;
  }
}
