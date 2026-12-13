/**
 * 渲染层 Electron 环境判定与桌面 shim 调用入口。
 *
 * 集中管理所有 `window.tjElectron` 分支判定，供 http / credentials /
 * reminder / logExport / 日历导出共用；分支判定逻辑可单测
 * （见 scripts/verify-electron-wiring.ts）。
 *
 * 行为约定：
 * - 无 window.tjElectron 时一律按网页/原生原有逻辑走，isElectron() 为 false；
 * - 有 window.tjElectron 时为桌面端：校园请求走直连桥（http.ts），凭证走
 *   主进程 safeStorage，通知走主进程 Notification，文件写出走保存对话框；
 * - shim 调用失败时不静默吞错：安全存储抛明确错误，通知返回 false，
 *   保存对话框返回 { saved: false, error? }，由调用方决定提示文案。
 */

/** window.tjElectron 的类型（声明见 src/types/electron.d.ts）。 */
export type TjElectronApi = NonNullable<Window['tjElectron']>;

export function getElectronApi(): TjElectronApi | undefined {
  const g = globalThis as unknown as { window?: { tjElectron?: TjElectronApi } };
  return g.window?.tjElectron;
}

/** 是否运行在 Electron 桌面壳内（渲染层存在 window.tjElectron）。 */
export function isElectron(): boolean {
  return getElectronApi() !== undefined;
}

/** 主进程 safeStorage（系统钥匙串）不可用时的统一报错文案。 */
export const ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE =
  '系统钥匙串不可用，无法安全保存登录凭证（当前设备没有可用的钥匙串/密钥环；登录本身仍可进行，但凭证不会被保存）';

/** 当前系统钥匙串是否可用；无 tjElectron 或 IPC 失败时返回 false。 */
export async function electronSecureStorageAvailable(): Promise<boolean> {
  const api = getElectronApi();
  if (!api) return false;
  try {
    return (await api.secureStorage.isAvailable()) === true;
  } catch {
    return false;
  }
}

/** 经主进程 safeStorage 读一条加密值（无值返回 null；钥匙串不可用时抛错）。 */
export async function electronSecureGetItem(key: string): Promise<string | null> {
  const api = getElectronApi();
  if (!api) throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  if (!(await electronSecureStorageAvailable())) {
    throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  }
  return api.secureStorage.getItem(key);
}

/** 经主进程 safeStorage 写一条加密值（钥匙串不可用时抛错）。 */
export async function electronSecureSetItem(key: string, value: string): Promise<void> {
  const api = getElectronApi();
  if (!api) throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  if (!(await electronSecureStorageAvailable())) {
    throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  }
  await api.secureStorage.setItem(key, value);
}

/** 经主进程 safeStorage 删一条加密值（钥匙串不可用时抛错）。 */
export async function electronSecureRemoveItem(key: string): Promise<void> {
  const api = getElectronApi();
  if (!api) throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  if (!(await electronSecureStorageAvailable())) {
    throw new Error(ELECTRON_SECURE_STORAGE_UNAVAILABLE_MESSAGE);
  }
  await api.secureStorage.removeItem(key);
}

/**
 * 弹一条桌面通知（主进程 Electron Notification）。
 * 无 tjElectron、或主进程报告未弹出（如无桌面环境）时返回 false，不抛错。
 */
export async function electronShowNotification(title: string, body: string): Promise<boolean> {
  const api = getElectronApi();
  if (!api) return false;
  try {
    const result = await api.showNotification({ title, body });
    return result?.shown === true;
  } catch {
    return false;
  }
}

export interface ElectronSaveTextFileResult {
  saved: boolean;
  path?: string;
  error?: string;
}

/**
 * 主进程保存对话框 + 写文本文件（日志导出、.ics 导出共用）。
 * 用户取消返回 { saved: false }；无 tjElectron 或对话框/写盘失败返回
 * { saved: false, error }，由调用方抛明确错误，不静默失败。
 */
export async function electronSaveTextFile(
  defaultPath: string,
  content: string,
): Promise<ElectronSaveTextFileResult> {
  const api = getElectronApi();
  if (!api) return { saved: false, error: '当前不是 Electron 桌面端' };
  try {
    return await api.saveTextFile({ defaultPath, content });
  } catch (err) {
    return { saved: false, error: (err as Error)?.message ?? String(err) };
  }
}

/**
 * 登出清桌面会话：主进程内存 Cookie Jar + 加密持久化一并清除。
 * 非 Electron 或旧壳无此 API 时静默跳过，不阻断登出。
 */
export async function electronClearSessionCookies(): Promise<void> {
  const api = getElectronApi();
  if (!api || typeof api.clearSessionCookies !== 'function') return;
  try {
    await api.clearSessionCookies();
  } catch {
    /* 清理失败不阻断登出 */
  }
}
