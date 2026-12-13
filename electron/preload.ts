/**
 * TJLoader 桌面端 preload 脚本。
 *
 * 只通过 contextBridge 向渲染层暴露最小 API：
 * - tjElectron.directFetch(url, options)：直连 *.tongji.edu.cn 的请求桥（主进程实现）
 * - tjElectron.getAppInfo()：版本号、平台、架构、Electron 版本
 * - tjElectron.secureStorage：主进程 safeStorage（系统钥匙串）加密存取登录凭证
 * - tjElectron.showNotification(options)：主进程 Electron Notification（课前提醒）
 * - tjElectron.saveTextFile(options)：主进程保存对话框 + Node fs 写文本文件
 *   （日志导出、.ics 导出共用）
 *
 * 安全：contextIsolation 开启、nodeIntegration 关闭；渲染层拿不到 Node 能力，
 * 所有请求都要经过主进程的域名白名单与 Cookie Jar；文件写出只走用户在
 * 保存对话框里确认的路径。
 */

import { contextBridge, ipcRenderer } from 'electron';
import type { DirectFetchOptions, DirectFetchResult } from './directFetch';

export interface TjElectronAppInfo {
  version: string;
  platform: string;
  arch: string;
  electronVersion: string;
  isDev: boolean;
}

export interface TjElectronSecureStorageApi {
  /** 读加密凭证（无值返回 null；钥匙串不可用时抛错）。 */
  getItem: (key: string) => Promise<string | null>;
  /** 写加密凭证（钥匙串不可用时抛错）。 */
  setItem: (key: string, value: string) => Promise<void>;
  /** 删加密凭证（钥匙串不可用时抛错）。 */
  removeItem: (key: string) => Promise<void>;
  /** 当前系统钥匙串是否可用（safeStorage.isEncryptionAvailable()）。 */
  isAvailable: () => Promise<boolean>;
}

export interface TjElectronSaveTextFileOptions {
  /** 建议文件名（纯文件名时默认落到用户 Documents 目录；绝对路径按原样用）。 */
  defaultPath: string;
  /** 要写入的文本内容。 */
  content: string;
}

export interface TjElectronSaveTextFileResult {
  /** 用户确认保存且写盘成功。 */
  saved: boolean;
  /** 写盘成功时的完整路径。 */
  path?: string;
  /** 未保存且非用户取消时的原因（对话框/写盘失败，无桌面环境时亦然）。 */
  error?: string;
}

export interface TjElectronNotificationOptions {
  title: string;
  body: string;
}

export interface TjElectronNotificationResult {
  shown: boolean;
  error?: string;
}

export interface TjElectronApi {
  /** 直连 *.tongji.edu.cn（主进程 Node fetch + 内存 Cookie Jar + 手动跟随重定向）。 */
  directFetch: (url: string, options?: DirectFetchOptions) => Promise<DirectFetchResult>;
  getAppInfo: () => Promise<TjElectronAppInfo>;
  /** 系统钥匙串加密存储（safeStorage），与 Capacitor SecureStorage 调用面一致。 */
  secureStorage: TjElectronSecureStorageApi;
  /** 弹出一条桌面通知（课前提醒）；无桌面环境时返回 { shown: false, error }。 */
  showNotification: (
    options: TjElectronNotificationOptions,
  ) => Promise<TjElectronNotificationResult>;
  /** 保存对话框 + 写文本文件（日志/.ics 导出）；用户取消返回 { saved: false }。 */
  saveTextFile: (
    options: TjElectronSaveTextFileOptions,
  ) => Promise<TjElectronSaveTextFileResult>;
  /** 登出清会话：主进程内存 Cookie Jar 与加密持久化一并清除。 */
  clearSessionCookies: () => Promise<{ cleared: boolean }>;
}

const api: TjElectronApi = {
  directFetch: (url, options = {}) =>
    ipcRenderer.invoke('tj-direct-fetch', url, options) as Promise<DirectFetchResult>,
  getAppInfo: () => ipcRenderer.invoke('tj-app-info') as Promise<TjElectronAppInfo>,
  secureStorage: {
    getItem: (key) => ipcRenderer.invoke('tj-secure-storage-get', key) as Promise<string | null>,
    setItem: (key, value) =>
      ipcRenderer.invoke('tj-secure-storage-set', key, value) as Promise<void>,
    removeItem: (key) => ipcRenderer.invoke('tj-secure-storage-remove', key) as Promise<void>,
    isAvailable: () =>
      ipcRenderer.invoke('tj-secure-storage-available') as Promise<boolean>,
  },
  showNotification: (options) =>
    ipcRenderer.invoke('tj-show-notification', options) as Promise<TjElectronNotificationResult>,
  saveTextFile: (options) =>
    ipcRenderer.invoke('tj-save-text-file', options) as Promise<TjElectronSaveTextFileResult>,
  clearSessionCookies: () =>
    ipcRenderer.invoke('tj-clear-session-cookies') as Promise<{ cleared: boolean }>,
};

contextBridge.exposeInMainWorld('tjElectron', api);
