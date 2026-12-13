/**
 * TJLoader 桌面端主进程（Electron）。
 *
 * 职责：
 * 1. 创建窗口，加载 Vite 构建产物 `dist/index.html`（生产）或 Vite 开发服务器（开发）。
 * 2. 提供直连请求桥 `tj-direct-fetch`：主进程用 Node fetch 直接请求
 *    *.tongji.edu.cn，自带内存 Cookie Jar（见 cookieJar.ts / directFetch.ts），
 *    手动跟随重定向，每跳都收集 Set-Cookie——与 iOS 原生 CapacitorHttp 的
 *    直连链路思路一致，不走网页版的 /__tjproxy__/ 代理。
 * 3. 桌面 shims（渲染层已接线，见 src/services/http.ts 等）：
 *    - `tj-secure-storage-*`：safeStorage（系统钥匙串）加密存取登录凭证，
 *      密文以 JSON 存于 userData/secure-storage.json；钥匙串不可用
 *      （如无桌面环境的服务器）时显式抛错，渲染层不静默降级为明文；
 *    - `tj-show-notification`：Electron Notification（课前提醒），无桌面
 *      环境时返回 { shown: false, error }；
 *    - `tj-save-text-file`：dialog.showSaveDialog + Node fs 写文本文件
 *      （日志导出、.ics 导出），用户取消返回 { saved: false }。
 *
 * 现状（2026-12-09）：桥的链路已搭通，渲染层已接线——`src/services/http.ts`
 * 在 window.tjElectron 存在时走直连桥。直连能否过同济 CAS，需上海服务器
 * 上跑 Electron 真机（假凭证）验证后才能定论（见 docs/desktop-electron.md）。
 *
 * 隐私：桥只允许 *.tongji.edu.cn；主进程日志只记方法 + 域名 + 状态码，
 * 永不记录 URL 查询串、请求/响应体、Cookie 值。凭证密文只存于本机 userData，
 * 主进程日志不记任何凭证值。
 */

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  shell,
} from 'electron';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { MemoryCookieJar } from './cookieJar';
import { createDirectFetcher, isTongjiHost } from './directFetch';
import { isAllowedExternalUrl } from './externalOpen';
import { sanitizeWindowState, type WindowState } from './windowState';

const jar = new MemoryCookieJar();
const directFetch = createDirectFetcher({ isAllowedHost: isTongjiHost, jar });

/**
 * 加密凭证存储文件：userData/secure-storage.json，内容为 { [key]: base64(safeStorage 密文) }。
 * safeStorage 只负责加密，不负责持久化；持久化由本文件承担。
 * 钥匙串不可用时（isEncryptionAvailable() 为 false，如无桌面环境的 Linux
 * 服务器）所有读写显式抛错，不写明文、不写弱加密文件。
 */
function secureStorageFilePath(): string {
  return path.join(app.getPath('userData'), 'secure-storage.json');
}

function assertSecureStorageAvailable(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      '系统钥匙串不可用，无法安全保存登录凭证（当前设备没有可用的钥匙串/密钥环；登录本身仍可进行，但凭证不会被保存）',
    );
  }
}

async function readSecureStore(): Promise<Record<string, string>> {
  try {
    const raw = await readFile(secureStorageFilePath(), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
    return {};
  } catch (err) {
    // 文件不存在 = 尚未存过任何凭证；损坏的 JSON 同样按空处理并在下次写入时覆盖。
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return {};
    console.warn('[electron-secure-storage] 存储文件读取失败，按空处理:', (err as Error)?.message);
    return {};
  }
}

async function writeSecureStore(store: Record<string, string>): Promise<void> {
  await writeFile(secureStorageFilePath(), JSON.stringify(store), 'utf-8');
}

/**
 * 会话持久化：Cookie Jar 序列化后经 safeStorage 加密存入同一 secure store
 * （键 __tj_cookie_jar_v1），启动恢复、登出清除。钥匙串不可用时只用内存
 * Jar（退出丢登录、靠已存凭证自动重登），绝不降级明文落盘。
 */
const COOKIE_JAR_STORE_KEY = '__tj_cookie_jar_v1';
let jarPersistTimer: ReturnType<typeof setTimeout> | null = null;

async function persistCookieJar(): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) return;
  try {
    const store = await readSecureStore();
    store[COOKIE_JAR_STORE_KEY] = safeStorage
      .encryptString(JSON.stringify(jar.serialize()))
      .toString('base64');
    await writeSecureStore(store);
  } catch (err) {
    console.warn('[electron-session] Cookie Jar 持久化失败:', (err as Error)?.message);
  }
}

function schedulePersistCookieJar(): void {
  if (jarPersistTimer) clearTimeout(jarPersistTimer);
  jarPersistTimer = setTimeout(() => {
    jarPersistTimer = null;
    void persistCookieJar();
  }, 1000);
}

async function restoreCookieJar(): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) return;
  try {
    const store = await readSecureStore();
    const cipher = store[COOKIE_JAR_STORE_KEY];
    if (!cipher) return;
    const plain = safeStorage.decryptString(Buffer.from(cipher, 'base64'));
    const restored = jar.restore(JSON.parse(plain) as unknown, isTongjiHost);
    console.log(`[electron-session] 已恢复持久化会话 Cookie ${restored} 条`);
  } catch (err) {
    console.warn('[electron-session] 会话恢复失败，按未登录处理:', (err as Error)?.message);
  }
}

async function clearPersistedCookieJar(): Promise<void> {
  jar.clear();
  if (!safeStorage.isEncryptionAvailable()) return;
  try {
    const store = await readSecureStore();
    if (COOKIE_JAR_STORE_KEY in store) {
      delete store[COOKIE_JAR_STORE_KEY];
      await writeSecureStore(store);
    }
  } catch (err) {
    console.warn('[electron-session] 会话清除失败:', (err as Error)?.message);
  }
}

/** 窗口尺寸/位置记忆（非敏感，明文 JSON；损坏回退默认）。 */
function windowStateFilePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readWindowState(): WindowState {
  try {
    return sanitizeWindowState(
      JSON.parse(readFileSync(windowStateFilePath(), 'utf-8')) as unknown
    );
  } catch {
    return sanitizeWindowState(null);
  }
}

let windowStateTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveWindowState(win: BrowserWindow): void {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    if (win.isDestroyed()) return;
    const bounds = win.getNormalBounds();
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: win.isMaximized(),
    };
    void writeFile(windowStateFilePath(), JSON.stringify(state), 'utf-8').catch(
      () => undefined
    );
  }, 500);
}

function createWindow(): BrowserWindow {
  const state = readWindowState();
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined
      ? { x: state.x, y: state.y }
      : {}),
    minWidth: 960,
    minHeight: 600,
    title: 'TJLoader',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (state.maximized) win.maximize();
  win.on('resize', () => scheduleSaveWindowState(win));
  win.on('move', () => scheduleSaveWindowState(win));
  win.on('close', () => scheduleSaveWindowState(win));

  // 外部打开：window.open 一律拦截，白名单域名走系统浏览器，
  // 非白名单拒绝（不开裸 Electron 窗口、不外开任意站点）。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    } else {
      let host = '(invalid)';
      try {
        host = new URL(url).hostname;
      } catch {
        /* 保持占位 */
      }
      console.warn(`[electron-external] 拒绝打开非白名单链接: ${host}`);
    }
    return { action: 'deny' };
  });
  // 主框架导航离开应用本身（file:// 或开发服务器）时同样外开/拒绝。
  win.webContents.on('will-navigate', (event, url) => {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (url.startsWith('file://') || (devServerUrl && url.startsWith(devServerUrl))) {
      return;
    }
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // 无头冒烟测试用：窗口加载完成后自动退出（见 docs/desktop-electron.md）。
  if (process.env.TJLOADER_ELECTRON_SMOKE_TEST === '1') {
    win.webContents.once('did-finish-load', () => {
      console.log(
        `[electron-smoke-test] window loaded: ${devServerUrl ? `dev server ${devServerUrl}` : 'dist/index.html'}`,
      );
      setTimeout(() => app.quit(), 500);
    });
    setTimeout(() => {
      console.log('[electron-smoke-test] timeout, quitting');
      app.quit();
    }, 20_000);
  }

  return win;
}

/** 精简菜单：只有应用、视图、窗口三组，不含开发者工具入口。 */
function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: 'TJLoader',
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '视图',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' as const },
        { role: 'close' as const },
        ...(isMac ? [] : [{ role: 'quit' as const }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'),
    ) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return app.getVersion();
  }
}

void app.whenReady().then(async () => {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  buildMenu();
  await restoreCookieJar();
  app.on('before-quit', () => {
    void persistCookieJar();
  });

  ipcMain.handle('tj-direct-fetch', async (_event, url: string, options = {}) => {
    // 仅记方法 + 域名 + 状态码，不记查询串与 body。
    const result = await directFetch(url, options);
    schedulePersistCookieJar();
    console.log(
      `[electron-bridge] ${(options.method ?? 'GET').toUpperCase()} ${new URL(result.finalUrl).hostname} -> ${result.status} (redirects=${result.redirectCount}, cookies=${jar.size})`,
    );
    return result;
  });
  ipcMain.handle('tj-app-info', () => ({
    version: readAppVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    isDev: Boolean(process.env.VITE_DEV_SERVER_URL),
  }));

  // ---- 凭证存储 safeStorage（系统钥匙串）----
  ipcMain.handle('tj-secure-storage-available', () => safeStorage.isEncryptionAvailable());
  ipcMain.handle('tj-secure-storage-get', async (_event, key: string) => {
    assertSecureStorageAvailable();
    const store = await readSecureStore();
    const cipher = store[key];
    if (!cipher) return null;
    try {
      return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
    } catch (err) {
      throw new Error(`加密凭证解密失败，需重新保存：${(err as Error)?.message ?? String(err)}`);
    }
  });
  ipcMain.handle('tj-secure-storage-set', async (_event, key: string, value: string) => {
    assertSecureStorageAvailable();
    const store = await readSecureStore();
    store[key] = safeStorage.encryptString(value).toString('base64');
    await writeSecureStore(store);
  });
  ipcMain.handle('tj-secure-storage-remove', async (_event, key: string) => {
    assertSecureStorageAvailable();
    const store = await readSecureStore();
    if (key in store) {
      delete store[key];
      await writeSecureStore(store);
    }
  });

  // ---- 登出清会话：内存 Jar + 加密持久化一并清除 ----
  ipcMain.handle('tj-clear-session-cookies', async () => {
    await clearPersistedCookieJar();
    return { cleared: true };
  });

  // ---- 课前提醒 Notification（无桌面环境时返回 shown:false，不抛错）----
  ipcMain.handle('tj-show-notification', (_event, options: { title: string; body: string }) => {
    try {
      const notification = new Notification({
        title: options.title,
        body: options.body,
      });
      notification.show();
      return { shown: true };
    } catch (err) {
      return { shown: false, error: (err as Error)?.message ?? String(err) };
    }
  });

  // ---- 保存对话框 + 写文本文件（日志导出、.ics 导出共用）----
  ipcMain.handle(
    'tj-save-text-file',
    async (_event, options: { defaultPath: string; content: string }) => {
      try {
        const defaultPath = path.isAbsolute(options.defaultPath)
          ? options.defaultPath
          : path.join(app.getPath('documents'), options.defaultPath);
        const win = BrowserWindow.getFocusedWindow() ?? undefined;
        const result = await dialog.showSaveDialog(win as BrowserWindow, { defaultPath });
        if (result.canceled || !result.filePath) {
          return { saved: false };
        }
        await writeFile(result.filePath, options.content, 'utf-8');
        return { saved: true, path: result.filePath };
      } catch (err) {
        // 无桌面环境时 showSaveDialog 调不起来，在此显式返回 error，不静默失败。
        return { saved: false, error: (err as Error)?.message ?? String(err) };
      }
    },
  );

  const win = createWindow();
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
